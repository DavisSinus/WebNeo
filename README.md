# WebNeo · 移动端网页开发 WebApp

> 在手机 / 平板 / 桌面的浏览器里，写代码、看效果、拖拖点点改样式、让 AI 帮你改页面，最后直接一键打包成可安装的 **Android APK**，或可添加到主屏幕的 **PWA WebApp**。同时提供 WebNeo 本体的 Android APK 壳，可直接安装使用。

WebNeo 是一个**纯前端、零构建、可离线**的网页开发 IDE（PWA）。它把**本地部署的 Monaco Editor**、**Material Design 3 组件（@material/web）**、**实时预览**、**可视化编辑**、**JavaScript 插件系统**、**Neo Assistant（多服务商 AI Agent + Harness 引擎）**、**独立终端与端口预览** 和 **APK / WebApp 打包器**装进了一个移动端优先的界面里。WebNeo Beta阶段的代码**100% 是由AI独自开发的，而这也是WebNeo 的一个独特起点。**


WebNeo 之前的版本日志（包括目前版本）请看**VERSIONLOG.md**。

---

## 📸 界面预览

### Beta4 新界面

| 移动端 · 首页项目卡片 | 设置中心 |
| --- | --- |
| ![Beta4 移动端首页](docs/screenshots/beta4-home.png) | ![Beta4 设置中心](docs/screenshots/beta4-settings.png) |
| **设置 · 自定义字体导入** | **设置 · 语法高亮实时预览** |
| ![自定义字体导入](docs/screenshots/beta4-custom-font.png) | ![语法高亮实时预览](docs/screenshots/beta4-highlight-preview.png) |
| **Neo Assistant · 模型提供商** | **独立终端** |
| ![模型提供商](docs/screenshots/beta4-ai-providers.png) | ![独立终端](docs/screenshots/beta4-terminal.png) |

### 经典界面

| 移动端 · 项目列表 | 移动端 · 文件树抽屉 |
| --- | --- |
| ![移动端项目](docs/screenshots/mobile-projects.png) | ![移动端文件树抽屉](docs/screenshots/mobile-drawer.png) |
| **移动端 · 代码编辑（VS Code 风格标签页 + 快捷输入键）** | **移动端 · 预览** |
| ![移动端代码编辑](docs/screenshots/mobile-code.png) | ![移动端预览](docs/screenshots/mobile-preview.png) |
| **移动端 · 打包项目（APK / PWA）** | **移动端 · APK 打包完成** |
| ![移动端打包项目](docs/screenshots/mobile-package.png) | ![移动端 APK 打包完成](docs/screenshots/mobile-package-result.png) |
| **移动端 · 可视化编辑** | **移动端 · 插件** |
| ![移动端可视化编辑](docs/screenshots/mobile-visual.png) | ![移动端插件](docs/screenshots/mobile-plugins.png) |
| **桌面端 · 代码 + 分屏预览** | **桌面端 · 可视化编辑** |
| ![桌面端代码页](docs/screenshots/desktop-code.png) | ![桌面端可视化编辑](docs/screenshots/desktop-visual.png) |
| **桌面端 · 项目** | **桌面端 · 预览** |
| ![桌面端项目](docs/screenshots/desktop-projects.png) | ![桌面端预览](docs/screenshots/desktop-preview.png) |
| **桌面端 · 浅色主题** | **桌面端 · 设置** |
| ![桌面端浅色主题](docs/screenshots/desktop-light.png) | ![桌面端设置](docs/screenshots/desktop-settings.png) |

---

## ✨ 功能一览

| 模块 | 说明 |
| --- | --- |
| **本地 Monaco 编辑器** | `vendor/monaco/vs` 本地部署 Monaco Editor 0.52.2（AMD 版），不依赖任何 CDN。含 HTML / CSS / JS / JSON / PHP 语言服务（补全、悬停、诊断、格式化），支持跟随应用明暗、VS Dark / VS Light、高对比主题及导入自定义 Monaco JSON 主题（设置页提供实时语法样式预览），可选本地打包的 JetBrains Mono / Fira Code / Source Code Pro 或导入 TTF / OTF / WOFF / WOFF2 自定义字体，字体大小、自动换行、Tab 宽度、Minimap 均可调。 |
| **移动端适配 · MD3** | 界面完全基于 Material Design 3 设计令牌，组件使用 `@material/web`（导航栏、开关、对话框等）并配合自定义 MD3 风格底部面板、Snackbar、分段按钮。支持 **动态配色（Material You）**：任选种子颜色，自动生成整套深浅色令牌。 |
| **项目与多文件** | 多项目（原生宿主：真实文件持久化到应用私有目录；浏览器下为 IndexedDB）、每个项目多文件（HTML / CSS / JS / JSON / MD / SVG / TXT）、**VS Code 风格标签页**（只列已打开文件、关闭不删文件、未保存圆点、拖拽重排、右键 / 长按菜单、全部关闭空态）、文件树抽屉（新建不再限制后缀，未适配的文件图标用文本图标；长按管理文件与文件夹：重命名 / 删除 / 引入文件 / 新建文件夹）、导入 `.html` / `.json` / `.zip`。8 套内置模板：4 套网页模板（空白项目、Material You、Flow 清单、Markdown 编辑器）+ 4 套 PHP 模板（PHP 空白文件、表单提交与服务器端验证、PDO 简易用户管理、会话登录与受保护页面）。 |
| **PHP 开发支持** | 内置本地 **PHP 8.4 WebAssembly 运行时（php-wasm）**，项目包含 `.php` 文件时按需懒加载，离线执行 `include / require`、`$_GET / $_POST / $_COOKIE / $_SESSION`、函数与类；表单提交、Cookie / Session 会话与 PDO 均已打通，PDO 接入本地 **PGlite（浏览器内 PostgreSQL，数据存 IndexedDB）**。Monaco 提供 PHP 补全、函数签名提示与实时诊断，并接入「问题清单」；提供 4 套 PHP 工程模板。在 Android 原生外壳中可结合终端启动 `php -S 127.0.0.1:8080` 并通过「端口预览」直接查看运行结果。 |
| **实时预览** | 把本地 `<link rel="stylesheet">` 与 `<script src>` 内联进预览文档，支持手机（390×844）/ 平板 / 桌面三种设备框等比缩放；内置控制台（捕获 `console.*` 与运行时错误、未捕获 Promise 拒绝）；宽屏（≥1000px）时在代码页提供**分屏实时预览**，编辑后自动刷新；PHP 页面加载时显示 MD3 风格加载页（紫色 PHP 图标、文件名、不定进度条）。**端口预览**（原生外壳）：预览菜单 / 终端可把 `127.0.0.1` 上的本地服务转发为独立虚拟主机 `https://p<端口>.webneo.local/`，根路径资源、重定向、POST 表单与中文路径均可正常代理。 |
| **可视化编辑** | 手机端全屏可视化编辑（去掉手机边框），平板保留「左预览 + 右属性面板」双栏；点选任意元素后弹出底部对象调整台，可修改颜色、背景、字号、字重、对齐、内边距、外边距、圆角、间距、显示模式、Flex 方向 / 主轴 / 交叉轴；直接编辑文本、增删改属性；插入组件库；上移 / 下移 / 复制 / 删除 / 选择父级；完整撤销重做。修改自动写回 HTML 源码。 |
| **JS 插件系统** | 纯 JavaScript 插件：`WebNeo.plugin({ id, name, permissions, activate(ctx) })`。可注册命令（命令面板）、工具栏按钮、改写预览 HTML、监听 save / preview / package 等钩子、注册 AI 工具、读写项目文件、操作编辑器与 UI 面板。**安全模型**：插件运行在独立沙箱 iframe（`sandbox="allow-scripts"`、无同源、自带严格 CSP），每次调用按 `permissions` 逐项鉴权；安装前静态解析 manifest（不执行插件代码）并弹出权限确认面板。内置 5 个示例插件：UI 片段库、暗色预览、SEO 体检、配色提取器、LSP 扩展示例。详见 [docs/PLUGIN_API.md](docs/PLUGIN_API.md)。 |
| **Neo Assistant · AI Agent** | 兼容任何 OpenAI 格式的 `/chat/completions` 接口，支持多 API 服务商 / 多模型配置、启用停用与默认模型切换；模型设置可配置上下文长度（32K–2M 或自定义）、是否支持图片输入、是否支持推理及可用档位（低 / 中 / 高 / 超高 / 极限）。Agent 模式可调用文件读写、`build_project`（仅 WebApp 可打包）、`visit_url`、`http_get/post/put/delete` 以及插件注册的工具，每次写入 / 删除先弹窗确认；支持图片多模态输入、流式输出、停止生成、Token 消耗显示、错误消息持久保留与上下文自动压缩。统一 Harness 引擎提供「正常档 / 节俭档」两套 Toolcall 策略，并兼容 `QZ_CALL` 防注入。**安全约束**：API Key 用 Android Keystore / WebCrypto AES-GCM 加密封存，导出数据不含 Key；写入 / 删除仅限当前项目。 |
| **打包项目（APK / PWA）** | 点「打包项目」可选两种产物：**① APK**：在浏览器内完成模板壳注入 + 应用名替换 + APK v2 签名，直接下载可安装 APK（详见下方说明）；**② PWA WebApp ZIP**：自动生成 `manifest.webmanifest`、`sw.js`（离线缓存）、192 / 512 / maskable 应用图标（按主题色实时绘制）、`README.txt`，并注入 manifest、主题色、Apple 图标等 meta。解压后部署到任意静态托管即可「添加到主屏幕」离线运行。 |
| **PWA 本体** | WebNeo 自身也是可安装、可离线的 PWA：`manifest.webmanifest` + `sw.js` 预缓存应用外壳，Monaco 的语言包等运行时资源采用 stale-while-revalidate 按需缓存。 |
| **Android APK（原生工程）** | **Native Shell + JSBridge**：前端 IDE 核心跑在 WebView / 本地页面（虚拟 `https://webneo.local/` 源，ES Modules / Worker / SW 均为安全上下文），原生宿主 Shell 负责文件系统（沙盒工作区 `filesDir/workspace`）、项目/插件/设置存储（真实文件落盘）、进程运行时、终端、端口转发、运行时权限、生命周期与 Android Keystore 密钥库；前端统一通过 `window.WebNeoHost`（`js/host.js`）调宿主。支持文件选择、`window.__webneoBack` 系统返回键接管、原生导出（打包 APK / ZIP / 导出 JSON 保存到 `Download/WebNeo`）、「更多 → 终端」面板。 |
| **独立设置页** | 设置中心 + 分类详情页，支持搜索全部设置：外观（浅色 / 深色 / 自动、MD3 主题色与自定义取色）、编辑器（语法高亮主题与实时语法预览、自定义主题导入 / 删除、自定义字体导入 / 删除、字体大小、自动换行、Tab 宽度、Minimap、自动保存）、预览自动刷新、Neo Assistant 服务商 / 模型 / Toolcall 工具管理、数据导出 / 清空、关于与致谢（从设置进入，退出返回设置页）。 |
| **独立终端** | 原生外壳内提供固定深色 Termux 风格终端页，支持多会话标签切换、输入法与返回键适配；首页标题栏与编辑页运行按钮右侧可直接进入；端口转发列表可一键打开端口预览。 |
| **编辑体验与界面** | 独立可隐藏编辑工具栏（搜索 / 取色 / 选择文件路径 / 加密编码 / 复制行 / 粘贴行 / 删除整行 / 清空行 / 格式化）；水滴光标双击选词、拖动选区与自动滚动优化；桌面端宽屏采用 VS Code 风格布局（活动栏 + 资源管理器 + 分屏）；手机 / 平板标题栏右对齐；统一浅色微渐变超椭圆 FAB；Web / WebApp 创建页与首页卡片重做；预览卡尺与可视化编辑全屏化。 |
| **其它** | 命令面板（`Ctrl/Cmd+K`）、全局搜索式操作、`.webneo.json` 项目备份导出 / 导入、全部数据导出、系统主题跟随、多种种子色一键切换、预览卡尺测量、插件源码预览跟随编辑器主题、设置页「感谢项目及相关资源」致谢页。 |

---

## 🚀 快速开始

WebNeo 使用 ES Modules、Monaco Worker 与 Service Worker，**必须通过 HTTP(S) 访问，不能直接双击 `index.html`（file://）打开**。

```bash
cd WebNeo
python3 serve.py            # 推荐：http://localhost:5173（站点根 = app/src/main/assets/www；自动补齐 MIME、禁用缓存）
# 或（前端 IDE 核心在 app/src/main/assets/www）
npx serve app/src/main/assets/www
```

- 电脑浏览器打开 `http://localhost:5173/`，即可获得完整桌面体验（宽屏自动出现分屏预览，AI 面板停靠右下角）。
- 手机与电脑连同一 Wi-Fi 后，用 `serve.py` 打印的局域网地址访问（在手机上体验移动端布局）。
- 安装为 App / 离线使用需要 **HTTPS 或 localhost**：可部署到 GitHub Pages、Vercel、Netlify、Cloudflare Pages 等任意静态托管；局域网 HTTP 访问时除 Service Worker 离线缓存外全部功能可用。

> 首次打开是空项目列表，可从新建项目页选择模板（空白 / Material You / Flow 清单 / Markdown / 4 套 PHP 模板），也可以让 Neo Assistant 帮你生成第一个网页。

### 安装 Android APK

直接安装 [`WebNeo-Beta4.apk`](https://github.com/DavisSinus/WebNeo/releases/download/v1.0-beta4/WebNeo-Beta4.apk)（Android 7.0 / API 24 及以上，`targetSdk 34`；权限：网络、安装未知应用、通知、前台服务）：

- 应用名 **WebNeo**，包名 **`io.sinus.webneo`**，版本 Beta4（versionCode 35，原生宿主 Shell 版）。
- ⚠️ 包名改为小写 **`io.sinus.webneo`**（旧版 `sbzy.sinus.webneo`、上一轮原生版 `io.Sinus.WebNeo` 均与之不同），属于全新应用：**无法覆盖安装旧版**，可与旧版并存，两者数据不互通（升级前请先在旧版里导出项目 JSON）。
- APK 自带 Web 资源，**离线可用**；界面在系统 WebView 中运行，数据由原生宿主保存到应用私有目录（`filesDir/store`、`settings.json`、`workspace/`），文件导出（项目 JSON、WebApp ZIP、打包的 APK）会保存到系统「下载/WebNeo」目录。
- 这是标准 Android 工程（`app/src/main/...`），可用 Android Studio 打开，也可以免 Gradle 命令行构建；旧版 `WebNeoAndroid` 桥已整体替换为统一的 **Native Shell + JSBridge**（`window.WebNeoHost`），详见 **[docs/NATIVE_SHELL.md](docs/NATIVE_SHELL.md)**。
- 重新构建：`ANDROID_HOME=/path/to/android-sdk WEBNEO_KS=/路径/keystore.jks WEBNEO_KS_PASS=口令 tools/build_android.sh`（需要 build-tools、平台 android.jar、JDK 11+ 或 `ECJ_JAR`；脚本直接编译 `app/src/main/java/**.java` 并把 `app/src/main/assets` 打进 APK；签名证书与口令**不随仓库分发**，只通过环境变量传入，详见 `docs/NATIVE_SHELL.md`）。
- Gradle 用户：仓库根含 `settings.gradle` / `build.gradle` / `app/build.gradle`（AGP 7.4.2、纯 framework 无第三方依赖），`gradle :app:assembleDebug` 即可；清单里的 `package` 属性与 Gradle `namespace` 保持一致（`io.sinus.webneo`）。
  - 非 x86 主机（如 arm64）：官方 build-tools 的 `aapt2`/`zipalign` 是 x86_64 二进制，需改用发行版自带版本，例如
    `ANDROID_HOME=/opt/asdk AAPT2=/usr/bin/aapt2 ZIPALIGN=/usr/bin/zipalign tools/build_android.sh`。

---

## 📱 界面与使用

共 5 个视图。**桌面端（≥900px 且指针为鼠标）**底部为 MD3 导航栏 + 顶部栏，代码页右侧为分屏实时预览；**手机端与平板（≤899px，或 768–1366px 的触摸设备）**隐藏底部导航，改为顶部按视图分组的图标工具栏，编辑页通过左上角按钮打开文件树抽屉，键盘上方提供快捷输入键行（平板保留可视化编辑的左右双栏实时修改效果）：

1. **项目**：项目卡片列表、4 个快捷入口（新建项目 / AI 生成网页 / 可视化编辑 / 打包 WebApp）、新建与导入。
2. **代码**：文件标签页 + 工具栏（撤销 / 重做 / 查找 / 格式化 / 分屏 / 命令面板 / 插件按钮）+ 本地 Monaco；状态栏显示光标、语言与保存状态。宽屏下右侧为分屏实时预览。
3. **预览**：设备切换（手机 / 平板 / 桌面）、刷新、控制台面板（错误 / 警告计数徽标）。
4. **可视化**：上方为可点选的实时页面，下方（桌面端为右侧）为属性面板：样式 / 内容 / 属性 / 组件。
5. **插件**：已安装插件（启用开关、查看源码、卸载）、示例插件画廊（一键安装）、开发文档、在线编写插件、从 `.js` 文件安装。

桌面顶部栏：菜单（新建 / 导入 / 重命名 / 打包 / 导出项目 JSON / 导出单文件 HTML / 命令面板 / 设置）、命令面板、打包、设置；手机端顶部图标工具栏中「⋮」更多面板同样可打开格式化、查找、可视化、新建文件、插件管理、AI、打包、设置等操作。魔法棒 FAB 可唤起 Neo Assistant（桌面端各视图可用；手机端仅在项目页显示，编辑页 / 预览页可从「更多」中的「AI 助手」打开）。

**AI 配置**：设置 → AI 助手 → 选择服务商或自定义 Base URL / API Key / 模型 → 测试连接。填 DeepSeek 的 `sk-...` 即可使用 `deepseek-chat`；任何 OpenAI 兼容网关同理。

---

## 🏗️ 技术架构

```
WebNeo/                        原生 Android 工程（Gradle 目录布局；没有 Gradle 也能用 tools/build_android.sh 编译）
├── settings.gradle            根工程：include ':app'
├── build.gradle               AGP 7.4.2 插件声明
├── app/
│   ├── build.gradle           namespace io.sinus.webneo，compileSdk 34 / minSdk 24，纯 framework 无第三方依赖
│   └── src/main/
│       ├── AndroidManifest.xml  包名 io.sinus.webneo，versionCode 35 / versionName Beta4；INTERNET / REQUEST_INSTALL_PACKAGES /
│       │                        POST_NOTIFICATIONS / FOREGROUND_SERVICE(_SPECIAL_USE)；MainActivity + HostService
│       ├── java/io/sinus/webneo/  原生宿主 Shell（原生 Android 代码，纯 android.* + org.json）
│       │   ├── MainActivity.java          WebView 宿主：资产服务、p<端口>.webneo.local 独立虚拟主机与 /__port/<p>/ 兼容端口代理、文件选择、返回键、生命周期/权限回调
│       │   ├── bridge/NativeBridge.java   window.WebNeoHost：init(token) 握手 / invoke 异步 / callSync 同步
│       │   ├── shell/WebNeoShell.java     宿主门面：方法分发、事件推送、设置/存储、下载/安装/Intent
│       │   ├── fs/WorkspaceFs.java        沙盒工作区文件系统（filesDir/workspace，PathGuard 防穿越）
│       │   ├── fs/ProjectStore.java       项目存储（store/projects/<id>/{project.json, files/, binaries/}）
│       │   ├── fs/KvStore.java            plugins / kv 的 JSON 文件存储
│       │   ├── crypto/SecretVault.java    API Key 密钥库（Android Keystore AES-256-GCM）
│       │   ├── proc/ProcessManager.java   /system/bin/sh 的 exec / spawn / list / kill（流式 proc.output / proc.exit）
│       │   ├── term/TerminalManager.java  管道驱动交互式 sh 会话（无 PTY，term.data / term.exit）
│       │   ├── net/PortForwardManager.java 127.0.0.1 TCP 转发 + WebView HTTP 代理（仅 GET/HEAD）
│       │   ├── perm/PermissionManager.java 通知 / 安装未知应用 运行时权限
│       │   ├── service/HostService.java   可选前台保活服务（specialUse FGS）
│       │   └── util/Json.java             JSON / IO 工具
│       ├── res/               主题、颜色、启动背景、通知小图标、各密度 mipmap
│       └── assets/www/        前端 IDE 核心（直接打进 APK，WebView 从 https://webneo.local/ 加载）
│           ├── index.html             应用外壳（顶部栏、5 个视图、底部 MD3 导航、AI 面板；含页面级 CSP 与宿主握手/事件队列内联脚本）
│           ├── manifest.webmanifest   WebNeo 自身的 PWA 清单
│           ├── sw.js                  WebNeo 自身的 Service Worker（预缓存外壳 + 运行时缓存）
│           ├── icons/                 应用图标（源图 + 192/512/maskable PNG + apple-touch + favicon）
│           ├── css/app.css            全部样式：MD3 设计令牌、移动优先响应式布局、VS Code 风格桌面布局、独立终端与浅色微渐变超椭圆 FAB
│           ├── js/
│           │   ├── app.js             启动编排与全部业务胶水：路由、项目、文件、预览同步、设置、命令面板、打包表单
│           │   ├── host.js            统一 Host Bridge 适配层（原生 WebNeoHost ↔ 浏览器回退；fs/proc/term/port/perm/lifecycle/store/crypto…）
│           │   ├── terminal.js        原生终端面板：term.* 会话、端口转发、后台保活（仅原生模式出现）
│           │   ├── md3.js             Material You 动态配色：种子色 → 深浅色完整 MD3 令牌
│           │   ├── store.js           存储门面：原生 → store.* / settings.json / Keystore vault（含旧 IndexedDB 一次性迁移）；浏览器 → IndexedDB + localStorage + WebCrypto
│           │   ├── ui.js              图标、Toast、底部 Sheet、ActionSheet、md-dialog 封装、代码高亮（download 走 Host.file.saveDownload）
│           │   ├── templates.js       网页模板与模板注册（空白 / MD3 / Flow 清单 / Markdown）、8 个 UI 片段、12 个可视化组件
│           │   ├── templates-php.js   4 个 PHP 模板（空白 / 表单验证 / PDO 用户管理 / 会话登录）
│           │   ├── php.js             PHP 8.4 WebAssembly 运行时封装（php-wasm + PGlite PDO、Cookie / Session 桥接）
│           │   ├── editor.js          Monaco 宿主：主题、模型管理、格式化、光标 / 保存快捷键
│           │   ├── mobile-cursor.js   移动端光标水滴：光标 / 选区下方可拖拽的水滴把手 + 快捷操作气泡
│           │   ├── lsp.js             浏览器内 LSP 层（HTML / CSS / JS·TS / JSON + PHP）：复用本地 Monaco 语言服务与内置 PHP 语言服务
│           │   ├── preview.js         预览构建（内联本地 CSS/JS、控制台桥）、设备缩放、可视化运行时注入
│           │   ├── visual.js          可视化编辑器：选中信息、样式/内容/属性/组件面板、撤销重做、结构操作
│           │   ├── plugins.js         插件宿主（WebNeo.plugin API）+ 沙箱 iframe / 权限模型 + 5 个内置插件
│           │   ├── ai.js              SSE 流式 Chat Completions 客户端、多服务商/模型配置 + Neo Assistant
│           │   ├── harness.js         统一 Harness 引擎（正常档 / 节俭档 Toolcall 策略、QZ_CALL 防注入）
│           │   ├── php-visual.js      可视化编辑写回 PHP 源码（保留 <?php ?> 动态代码）
│           │   ├── manifest.js        WebappManifest.json 读写
│           │   ├── build.js           纯前端 ZIP 打包（store 模式 + CRC32）、PWA 生成、导入解析
│           │   ├── sanitize.js        HTML 白名单消毒与 ZIP 路径清洗
│           │   ├── zip-import.js      导入 ZIP 项目的读取器（STORED + DEFLATE；路径清洗 + 上限防 ZIP 炸弹）
│           │   ├── apk-core.js / apk-axml.js / apk-key.js / apk.js   浏览器端「打包为 APK」流程
│           │   └── icons.js           内置 Material Symbols 图标集
│           ├── plugins/hello-webneo.js 可直接安装的示例插件
│           ├── docs/PLUGIN_API.md     插件开发指南（随 APK 一起提供，应用内可读）
│           └── vendor/       monaco/vs（0.52.2 AMD 本地版）、md3（@material/web 2.4.0 + material-color-utilities）、fonts（JetBrains Mono / Fira Code / Source Code Pro）、php-wasm（PHP 8.4）、pglite（本地 PostgreSQL）、apk-shell/shell.apk（项目打包壳模板）
├── docs/
│   ├── NATIVE_SHELL.md        原生宿主 Shell 与 JSBridge API 参考（协议、方法清单、存储布局、限制、安全边界）
│   └── screenshots/           界面截图
├── android-shell/             项目 APK 打包用的通用 WebView 壳模板工程（包名 sbzy.sinus.webneo.app，应用名占位符）
├── tools/
│   ├── make_icons.py          从 icons/icon-source.png 生成各尺寸 PWA 图标
│   ├── build_shell_template.sh 免 Gradle 编译通用壳模板 → vendor/apk-shell/shell.apk（assets/www/vendor）
│   └── build_android.sh       免 Gradle 构建原生工程 → APK（aapt2 → ecj/javac → d8 → zipalign → apksigner）
├── README.md
├── VERSIONLOG.md              版本更新日志
├── serve.py                   本地开发服务器（根目录 = app/src/main/assets/www，正确 MIME、无缓存）
└── .gitignore
```

**关键实现说明**

- **零构建**：全部源码为原生 ES Modules，浏览器直接运行；第三方库已预先打包为静态资源放在 `vendor/`，运行时不需要网络。
- **Monaco 本地加载**：`index.html` 中通过 AMD `loader.js` + 自定义 `MonacoEnvironment.getWorkerUrl`（Blob `importScripts` 指向本地 `workerMain.js`）加载，Worker 内 `baseUrl` 指向 `vs/` 的上一级目录，HTML/CSS/JS/JSON 语言服务均可用，无任何 CDN 请求。
- **动态配色**：`js/md3.js` 使用 `material-color-utilities` 的 `themeFromSourceColor` 生成 `--md-sys-color-*` 全套令牌（含自定义 surface-container 层级），所有组件与自定义样式只引用这些令牌，因此换种子色 / 切换深浅色即刻全界面生效（包括 Monaco 主题）。
- **存储**：在 Android 原生 App 里由原生宿主保存 —— 项目 = `filesDir/store/projects/<id>/`（`project.json` + 真实文本文件 `files/` + 真实二进制 `binaries/`），插件 / kv = `store/*.json`，设置 = `settings.json`，工作区/终端目录 = `filesDir/workspace/`；首次原生启动会把旧 IndexedDB（`webneo-db`）里的项目与插件迁移一次，旧 `localStorage` 设置迁移为 `settings.json`。在浏览器里仍是项目与插件存 IndexedDB、设置存 localStorage（IndexedDB 不可用时回退 localStorage）。首次打开写入 5 个内置插件中的前 3 个并默认启用，其余留在示例画廊。**API Key 不以明文落盘**：原生模式用 Android Keystore AES-GCM 256 封存（`{iv, ct, fp, vault:'android-keystore'}`），浏览器模式用 WebCrypto AES-GCM 256（不可导出 CryptoKey 在 IndexedDB；`localStorage` 只有密文）；导出数据不含 Key；旧版明文 Key 首次启动自动迁移为密文，旧浏览器密文在原生模式下无法解开，重新填一次 Key 即可。
- **预览沙箱**：普通预览与可视化编辑的 iframe 使用 `sandbox="allow-scripts allow-modals allow-forms allow-popups allow-downloads"` + `srcdoc`（**不含 `allow-same-origin`**，运行在不透明源里，触达不到父页面 DOM / localStorage / API Key / `WebNeoHost` 原生宿主桥），父子通过 `postMessage` 通信（校验 `e.source`）；预览脚本访问 `localStorage / sessionStorage / document.cookie` 时由注入的 runtime 兜底为内存实现；控制台与错误捕获通过注入的 runtime 完成；可视化模式额外注入选中高亮与元素信息 runtime。端口预览 iframe 加载原生代理的独立虚拟主机 `https://p<端口>.webneo.local/` 时才启用 `allow-same-origin`（与父页面 `https://webneo.local` 不同源，无法读取父页面令牌或宿主桥），以便本地服务正常使用 localStorage / session。
- **可视化回写**：可视化编辑在 `iframe` 的 DOM 上实时操作并回传 `body.innerHTML`，主进程用 `DOMParser` 把它写回源 HTML 的 `<body>` 内，保留 `<head>` 与格式化；历史栈保存快照，支持撤销 / 重做。
- **Neo Assistant / Harness 引擎**：`js/ai.js` 手写 SSE 解析（兼容非流式返回；若接口不支持 `tools` 会自动去掉工具重试一次），`js/harness.js` 统一调度正常档与节俭档 Toolcall（节俭档使用单入口 `qz_tool(name,args)` 与压缩后的工具说明，长写入截断时绝不写半截、提示或切正常档重试；`QZ_CALL / QZ_CALL_QUOTED` 文本防伪造注入）。支持多服务商与多模型、单项目多对话、图片多模态输入、推理档位 `reasoning_effort`、Token 统计与上下文自动压缩。**安全约束**：`write_file / delete_file` 只允许作用于当前打开的项目（读取工具可跨项目），且每次写入 / 删除都会先弹出确认面板（项目、路径、行数变化、内容预览），用户拒绝则不改动、不重试；插件工具调用也受沙箱权限约束。
- **WebApp 打包**：`js/build.js` 内置无依赖 ZIP 写入器（store + CRC32 + UTF-8 文件名）；图标用 Canvas 按所选主题色绘制；生成的 `sw.js` 为 cache-first 预缓存，安装后离线可用。
- **项目 APK 打包**：`android-shell/` 预编译为 `vendor/apk-shell/shell.apk`（`aapt2 link` 时以 `--min-sdk-version 24 --target-sdk-version 34` 生成，未签名、所有条目 STORED 且 4 字节对齐；应用名在 `resources.arsc` 中用 28 字节等长占位符 `WebNeoAppNamePlaceholder0000` 占位）。`js/apk.js` 拉取模板后调用 `js/apk-core.js`：解析 ZIP、去掉旧中央目录 / EOCD、写入壳条目 + `assets/www/*` 项目文件（新条目逐条计算 4 字节对齐 extra field `0xD935`）、在 `resources.arsc` 中把占位符替换为项目名（同步修正 UTF-8 与 UTF-16 长度）、用 WebCrypto SHA-256 / RSA-PSS 生成 **APK Signature Scheme v2** 签名块并重写 EOCD，产物经 `apksigner verify`（v2 true）、`zipalign -c 4`、`aapt2 dump badging` 校验。输出包名固定 `sbzy.sinus.webneo.app`、图标为 WebNeo、v2-only 自签名（无 v1 签名，Android 7.0+ 可安装）。
- **原生宿主 Shell + JSBridge**：`MainActivity` 是原生 Android 宿主（`app/src/main/java/io/sinus/webneo`）：`shouldInterceptRequest` 把 `https://webneo.local/<path>` 映射到 APK 的 `assets/www/<path>`（正确 MIME，ES Modules / Worker / SW 可用且不依赖网络），把 `https://webneo.local/__port/<本地端口>/…` 代理到端口转发对应的 `127.0.0.1` 端口（仅 GET/HEAD），向 HTML 下发 CSP 与 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`；`textZoom` 固定 100%，开启 DOM Storage（仅作浏览器模式回退）。前端唯一的原生接口是 `@JavascriptInterface` 对象 `window.WebNeoHost`（`init / invoke / callSync`）：每次启动 SecureRandom 生成一次性令牌经 URL fragment 注入、读取后立即抹掉，`init(token)` 常量时间校验握手，未握手调用一律 `EAUTH`；原生能力统一由 `WebNeoShell` 分发 —— `fs.*` 沙盒工作区、`store.*` 项目/插件/kv、`settings.*`、`crypto.*` Keystore 密钥库、`proc.*` 进程、`term.*` 终端、`port.*` 端口转发、`perm.*` 权限、`lifecycle.*` 生命周期与前台保活、`file.saveDownload`（API 29+ MediaStore 写入 `Download/WebNeo`）、`app.installApk`、`intent.open`；事件经 `window.__webneoHostEmit` 推送（`term.data/exit`、`proc.output/exit`、`lifecycle`、`perm.result`）。前端 `js/host.js` 把这些封装成 `Host.*`，`js/store.js` / `js/ui.js` / `js/app.js` 只依赖 `Host`，浏览器打开时 `Host.native=false` 自动回退原有实现。返回键先调用 `window.__webneoBack()`，未消费再交给 WebView 历史 / 系统。完整协议、方法表与限制见 **[docs/NATIVE_SHELL.md](docs/NATIVE_SHELL.md)**。
- **安全加固**：页面级 CSP（`index.html` meta + Android 壳响应头）；原生桥整体受一次性启动令牌握手保护（`fs.*` 仅限沙盒工作区、`port.*` 仅回环地址、路径与 id 清洗）；插件沙箱 iframe + `permissions` 权限表 + 安装确认面板（静态解析 manifest，不执行代码）+ 面板 HTML 白名单消毒（`js/sanitize.js`）；API Key 加密存储；AI 写入 / 删除确认与单项目限制；ZIP 导入路径清洗与条目数 / 单文件 / 总量上限；签名 keystore 移出仓库、构建脚本无默认口令。安全边界与残余风险见「数据与隐私 → 安全边界（说实话）」。

---

## 🧩 插件开发（30 秒版）

```js
WebNeo.plugin({
  id: 'my-plugin', name: '我的插件', version: '1.0.0', author: '你', icon: 'bolt',
  description: '一句话介绍',
  permissions: ['ui', 'commands', 'editor:read', 'editor:write', 'hooks', 'ai'],   // 沙箱权限声明，见 docs/PLUGIN_API.md 权限表
  activate: function (ctx) {
    ctx.commands.register({ id: 'hi', title: '打个招呼', run: function () { ctx.ui.toast('Hello WebNeo!'); } });
    ctx.toolbar.add({ id: 'footer', icon: 'code', title: '插入页脚', label: '页脚', run: function () {
      ctx.editor.insertHtml('<footer>© 2026</footer>', { at: 'smart' });
    }});
    ctx.preview.transform(function (html) { return html; });
    ctx.ai.registerTool({ name: 'echo', description: '回显文本', parameters: { type: 'object', properties: { text: { type: 'string' } } }, execute: async function (a) { return a.text; } });
  }
});
```

在「插件」页点击「编写插件」或「从 .js 文件安装插件」即可安装——安装 / 更新前会先弹出权限确认面板，列出插件声明的每一条 `permissions`（`network` 以红色高风险标出），未声明 `permissions` 的老插件按兼容模式处理并给出警告。`app/src/main/assets/www/plugins/hello-webneo.js` 是可直接安装的完整示例。完整 API、权限表与安全模型见 **[docs/PLUGIN_API.md](docs/PLUGIN_API.md)**。

---

## 📦 打包项目说明（APK / PWA WebApp）

项目页 / 编辑页「更多」/ 顶部栏点击「打包项目」（或命令面板「打包项目」），选择：

**① 打包为 APK**：在浏览器内使用`ZIP 重写 + v2 签名`的打包路线；后续会支持 `aapt2 → d8 → zipalign → apksigner` 全流程。直接在项目/build里输出 `<应用名>.apk`（约 180–200 KB），复制到 Android 手机安装即可（需在系统设置里允许浏览器 / 文件管理器「安装未知应用」）。说明与限制：

- 打包面板里可填写**应用名称 / 软件包名 / 版本名称 / 版本号**，WebApp 工程默认取根目录 `WebappManifest.json`；包名任意合法（如 `com.yourcompany.app`），多个项目 APK 之间不会互相覆盖。
- 应用图标为 WebNeo 图标；应用内页面通过虚拟 `https://webneo.local/` 从 APK 的 `assets/www/` 加载（入口由 `assets/www/.webneo-entry` 指定，支持 `native/index.html` 这类子目录入口），完全离线运行，除网络权限外不申请其他权限。
- 自签名（RSA-2048）且只有 APK Signature Scheme v2 签名，要求 Android 7.0+；产物会做结构自检（EOCD / 签名块 / 清单包名 / dex / assets）。
- 仅经过 `apksigner verify` / `zipalign -c 4` / `aapt2 dump badging` 静态校验，未在真机 / 模拟器上实际安装运行验证；在 WebNeo Android App 内打包时，APK 自动保存到系统「下载/WebNeo」目录并拉起系统安装器（通过 `Host.file.saveDownload` + `Host.app.installApk`）。

**② 打包 PWA ZIP**：原流程不变，产物示例：

```
webneo-<短名称>-webapp.zip
├── index.html               入口（已注入 manifest / theme-color / apple meta / SW 注册）
├── styles.css, app.js ...   项目源码（入口非 index.html 时会自动复制一份 index.html）
├── icons/icon-192.png, icon-512.png, icon-maskable-512.png
├── manifest.webmanifest     name / short_name / display: standalone / theme_color ...
├── sw.js                    离线 Service Worker（cache-first）
└── README.txt               部署与安装说明
```

部署到任意 HTTPS 静态服务器后：
- **Android Chrome**：地址栏菜单或页面提示「安装应用 / 添加到主屏幕」；
- **iOS Safari**：分享 →「添加到主屏幕」；
- **桌面 Chrome / Edge**：地址栏右侧安装图标。

---

## 🔒 数据与隐私

- 所有项目、插件、设置都保存在**本机**（Android App：应用私有目录 `filesDir`，由原生宿主读写；浏览器：IndexedDB / localStorage），不会上传到任何服务器。
- AI 设置中的 API Key 加密后保存在本机（Android App：Android Keystore AES-GCM 256，密钥不可导出、绑定设备；浏览器：WebCrypto AES-GCM 256，密钥是 IndexedDB 里不可导出的 CryptoKey，`localStorage` 只存 `{iv, ct, fp}` 密文；导出数据不含 Key；旧版明文 Key 首次启动自动迁移为密文）。请求由浏览器直接发往你配置的 Base URL。若服务商未开放浏览器跨域（CORS），连接会失败并给出提示——请选择支持浏览器直连的服务或自建代理网关。
- 没有遥测、统计或外部字体 / 脚本请求；WebNeo 运行时完全自包含。

### 安全边界（说实话）

| 威胁 | 已做的防护 | 仍然存在的残余风险 |
| --- | --- | --- |
| 恶意插件偷 Key / 读其他项目 / 偷偷写文件 / 发数据 | 独立源沙箱 iframe、严格 CSP（默认禁网）、逐 RPC 权限鉴权、安装前静态解析 + 权限确认、面板 HTML 消毒 | `network` 权限下插件可向外部发送它有权读到的内容；老插件兼容模式权限很大（会警告）；权限提示只弹一次 |
| 用户项目页面（预览 / 可视化 / 适配预览） | 去掉 `allow-same-origin`，不透明源无法触达父页、localStorage、桥 | 自己写的页面仍能发网络请求（本来就需要）；`allow-downloads / allow-popups` 仍保留；端口预览仅在独立虚拟主机 `p<端口>.webneo.local` 下启用同源，代理仅限已转发的 `127.0.0.1` 端口 |
| 导出 / 本地数据 | API Key 密文化、导出不含 Key、ZIP 导入路径清洗 + 大小上限 | 能执行主页面脚本的 XSS 可以调用解密函数；设备被 root / 调试器 attach 不在防护范围 |
| 原生桥（`WebNeoHost`） | 每次启动随机桥令牌 + `init` 常量时间握手，未握手一律 `EAUTH`；`fs.*` 限定沙盒工作区 + canonical 路径校验；`store.*` id/key 字符集白名单；`port.*` 仅回环地址、代理仅 GET/HEAD；进程/终端跑在应用 uid 沙盒；输出上限 | 壳内主页面同源的 XSS 可以读到令牌，从而使用全部宿主能力（文件 / 进程 / 终端）；终端与 `sh` 命令拥有应用 uid 的权限（与旧壳相同，不越出沙盒）；无 PTY；未在真机实测 |
| 签名证书 | 移出仓库、无默认口令、`.gitignore` | 早期源码包里曾公开过证书与口令，历史无法收回；未轮换密钥（轮换会让已安装用户无法覆盖升级） |

CSP 保留 `'unsafe-inline'` 与 http(s) 资源是为了不破坏用户项目里的内联脚本 / CDN 资源与 Monaco，因此它挡不住主页面自身的 DOM XSS。

## 🌐 本地部署的浏览器支持

推荐近两年的 Chrome / Edge（桌面与 Android）、Safari 16.4+（iOS / macOS）、Firefox 115+。移动端布局针对 390px 宽度优化，桌面端在 ≥1000px 时启用分屏预览与双栏可视化面板。

## 📄 第三方组件

| 组件 | 版本 | 许可 |
| --- | --- | --- |
| Monaco Editor | 0.52.2 | MIT |
| VS Code 语言服务（vscode-html / css / json-languageservice 等） | 随 Monaco 打包 | MIT |
| TypeScript | 5.4 | Apache-2.0 |
| @material/web | 2.4.0 | Apache-2.0 |
| Lit | 随 @material/web 打包 | BSD-3-Clause |
| @material/material-color-utilities | 0.3.0 | Apache-2.0 |
| Material Symbols (Rounded, 400) | 0.51.0 | Apache-2.0 |
| php-wasm | 0.2.0 | Apache-2.0 / GPL-2.0（双许可） |
| WeakerMap | 随 php-wasm 打包 | Apache-2.0 |
| PHP | 8.4 | PHP License 3.01 |
| PGlite | 本地打包版 | Apache-2.0 |
| PostgreSQL | PGlite 内核 | PostgreSQL License |
| Android Open Source Project | — | Apache-2.0 |
| PHP Logo（Colin Viebrock 设计） | — | CC BY-SA 4.0 |

WebNeo 采用**MIT协议**，可直接用于个人与商业项目。完整致谢列表与应用内展示见 WebNeo「设置 → 感谢项目及相关资源」。