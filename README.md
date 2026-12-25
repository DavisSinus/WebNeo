# WebNeo · 移动端网页开发 WebApp

> 在手机 / 平板 / 桌面的浏览器里，写代码、看效果、拖拖点点改样式、让 AI 帮你改页面，最后直接一键打包成可安装的 **Android APK**，或可添加到主屏幕的 **PWA WebApp**。同时提供 WebNeo 本体的 Android APK 壳，可直接安装使用。

WebNeo 是一个**纯前端、零构建、可离线**的网页开发 IDE（PWA）。它把**本地部署的 Monaco Editor**、**Material Design 3 组件（@material/web）**、**实时预览**、**可视化编辑**、**JavaScript 插件系统**、**内置 AI Agent** 和 **APK / WebApp 打包器**装进了一个移动端优先的界面里。WebNeo Beta阶段的代码**100% 是由AI独自开发的，而这也是WebNeo 的一个独特起点。**


WebNeo 之前的版本日志（包括目前版本）请看**VERSIONLOG.md**。

---

## 📸 界面预览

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
| **本地 Monaco 编辑器** | `vendor/monaco/vs` 本地部署 Monaco Editor 0.52.2（AMD 版），不依赖任何 CDN。含 HTML / CSS / JS / JSON 语言服务（补全、诊断、格式化），自定义深色 / 浅色主题，字体大小、自动换行、Tab 宽度均可调。 |
| **移动端适配 · MD3** | 界面完全基于 Material Design 3 设计令牌，组件使用 `@material/web`（导航栏、开关、对话框等）并配合自定义 MD3 风格底部面板、Snackbar、分段按钮。支持 **动态配色（Material You）**：任选种子颜色，自动生成整套深浅色令牌。 |
| **项目与多文件** | 多项目（IndexedDB 本地持久化）、每个项目多文件（HTML / CSS / JS / JSON / MD / SVG / TXT）、**VS Code 风格标签页**（只列已打开文件、关闭不删文件、未保存圆点、拖拽重排、右键 / 长按菜单、全部关闭空态）、文件树抽屉（长按重命名 / 删除）、导入 `.html` 或导出的 `.json`。4 套内置模板：空白项目（默认）、Material You（内置 MD3）、Flow 清单、Markdown 编辑器（实时可视化预览）。 |
| **实时预览** | 把本地 `<link rel="stylesheet">` 与 `<script src>` 内联进预览文档，支持手机（390×844）/ 平板 / 桌面三种设备框等比缩放；内置控制台（捕获 `console.*` 与运行时错误、未捕获 Promise 拒绝）；宽屏（≥1000px）时在代码页提供**分屏实时预览**，编辑后自动刷新。 |
| **可视化编辑** | 在预览中点选任意元素，右侧 / 底部面板可修改：颜色、背景、字号、字重、对齐、内边距、外边距、圆角、间距、显示模式、Flex 方向 / 主轴 / 交叉轴；直接编辑文本、增删改属性；插入组件库（标题、段落、按钮、图片、卡片、表单…）；上移 / 下移 / 复制 / 删除 / 选择父级；完整撤销重做。修改自动写回 HTML 源码。 |
| **JS 插件系统** | 纯 JavaScript 插件：`WebNeo.plugin({ id, name, activate(ctx) })`。可注册命令（命令面板）、工具栏按钮、改写预览 HTML、监听 save / preview / package 等钩子、注册 AI 工具、读写项目文件、操作编辑器与 UI 面板。内置 4 个示例插件：UI 片段库、暗色预览、SEO 体检、配色提取器。详见 [docs/PLUGIN_API.md](docs/PLUGIN_API.md)。 |
| **内置 AI 工具** | 「Neo AI」助手面板：兼容任何 OpenAI 格式的 `/chat/completions` 接口（预设 DeepSeek / OpenAI / 通义千问 / 自定义）。**Agent 模式**下模型可调用 `list_files / read_file / write_file / delete_file` 以及插件注册的工具，直接读写项目文件并自动刷新预览；非 Agent 模式下输出代码块，点「应用」即可写入对应文件。支持流式输出、停止生成、快捷指令。API Key 只保存在此浏览器的 localStorage。 |
| **打包项目（APK / PWA）** | 点「打包项目」可选两种产物：**① APK**：在浏览器内完成模板壳注入 + 应用名替换 + APK v2 签名，直接下载可安装 APK（详见下方说明）；**② PWA WebApp ZIP**：自动生成 `manifest.webmanifest`、`sw.js`（离线缓存）、192 / 512 / maskable 应用图标（按主题色实时绘制）、`README.txt`，并注入 manifest、主题色、Apple 图标等 meta。解压后部署到任意静态托管即可「添加到主屏幕」离线运行。 |
| **PWA 本体** | WebNeo 自身也是可安装、可离线的 PWA：`manifest.webmanifest` + `sw.js` 预缓存应用外壳，Monaco 的语言包等运行时资源采用 stale-while-revalidate 按需缓存。 |
| **Android APK** | 原生 WebView 壳：内置全部前端资源并通过虚拟 `https://webneo.local/` 源提供（ES Modules / Worker / Service Worker 均为安全上下文）；支持文件选择、`window.__webneoBack` 系统返回键接管（关闭 AI/面板 → 返回上一视图 → 退出）、原生导出（`window.WebNeoAndroid.saveFile` 将打包 APK / ZIP / 导出 JSON 等保存到 `Download/WebNeo`）。 |
| **其它** | 命令面板（`Ctrl/Cmd+K`）、全局搜索式操作、`.webneo.json` 项目备份导出 / 导入、全部数据导出、系统主题跟随、多种种子色一键切换。 |

---

## 🚀 快速开始

WebNeo 使用 ES Modules、Monaco Worker 与 Service Worker，**必须通过 HTTP(S) 访问，不能直接双击 `index.html`（file://）打开**。

```bash
cd WebNeo
python3 serve.py            # 推荐：http://localhost:5173（自动补齐 MIME、禁用缓存）
# 或
python3 -m http.server 5173
# 或
npx serve .
```

- 电脑浏览器打开 `http://localhost:5173/`，即可获得完整桌面体验（宽屏自动出现分屏预览，AI 面板停靠右下角）。
- 手机与电脑连同一 Wi-Fi 后，用 `serve.py` 打印的局域网地址访问（在手机上体验移动端布局）。
- 安装为 App / 离线使用需要 **HTTPS 或 localhost**：可部署到 GitHub Pages、Vercel、Netlify、Cloudflare Pages 等任意静态托管；局域网 HTTP 访问时除 Service Worker 离线缓存外全部功能可用。

> 首次打开会自动用 Material You 模板创建一个「我的第一个网页」项目，方便直接体验预览、可视化编辑、AI 与打包。

### 安装 Android APK

直接安装 `WebNeo-Beta2.apk`（Android 7.0 / API 24 及以上，`targetSdk 34`，仅申请网络权限）：

- 应用名 **WebNeo**，包名 **`io.sinus.webneo`**，版本 Beta2（versionCode 7）。
- ⚠️ 包名由旧版 `sbzy.sinus.webneo` 改为 `io.sinus.webneo`，属于全新应用：**无法覆盖安装旧版**，可与旧版并存，两者数据不互通（升级前请先在旧版里导出项目 JSON）。
- APK 自带 Web 资源，**离线可用**；界面在系统 WebView 中运行，文件导出（项目 JSON、WebApp ZIP）会保存到系统「下载/WebNeo」目录。
- 重新构建：`ANDROID_HOME=/path/to/android-sdk tools/build_android.sh`（需要 build-tools、平台 android.jar、JDK 11+ 或 `ECJ_JAR`；签名证书在 `android/webneo-release.jks`，默认口令 `webneo2026`，详见 `android/README.md`）。
  - 非 x86 主机（如 arm64）：官方 build-tools 的 `aapt2`/`zipalign` 是 x86_64 二进制，需改用发行版自带版本，例如
    `ANDROID_HOME=/opt/asdk AAPT2=/usr/bin/aapt2 ZIPALIGN=/usr/bin/zipalign tools/build_android.sh`。

---

## 📱 界面与使用

共 5 个视图。**桌面端（≥900px）**底部为 MD3 导航栏 + 顶部栏，代码页右侧为分屏实时预览；**手机端（≤899px）**隐藏底部导航，改为顶部按视图分组的图标工具栏，编辑页通过左上角按钮打开文件树抽屉，键盘上方提供快捷输入键行：

1. **项目**：项目卡片列表、4 个快捷入口（新建项目 / AI 生成网页 / 可视化编辑 / 打包 WebApp）、新建与导入。
2. **代码**：文件标签页 + 工具栏（撤销 / 重做 / 查找 / 格式化 / 分屏 / 命令面板 / 插件按钮）+ 本地 Monaco；状态栏显示光标、语言与保存状态。宽屏下右侧为分屏实时预览。
3. **预览**：设备切换（手机 / 平板 / 桌面）、刷新、控制台面板（错误 / 警告计数徽标）。
4. **可视化**：上方为可点选的实时页面，下方（桌面端为右侧）为属性面板：样式 / 内容 / 属性 / 组件。
5. **插件**：已安装插件（启用开关、查看源码、卸载）、示例插件画廊（一键安装）、开发文档、在线编写插件、从 `.js` 文件安装。

桌面顶部栏：菜单（新建 / 导入 / 重命名 / 打包 / 导出项目 JSON / 导出单文件 HTML / 命令面板 / 设置）、命令面板、打包、设置；手机端顶部图标工具栏中「⋮」更多面板同样可打开格式化、查找、可视化、新建文件、插件管理、AI、打包、设置等操作。魔法棒 FAB 可唤起 Neo AI（桌面端各视图可用；手机端仅在项目页显示，编辑页 / 预览页可从「更多」中的「AI 助手」打开）。

**AI 配置**：设置 → AI 助手 → 选择服务商或自定义 Base URL / API Key / 模型 → 测试连接。填 DeepSeek 的 `sk-...` 即可使用 `deepseek-chat`；任何 OpenAI 兼容网关同理。

---

## 🏗️ 技术架构

```
WebNeo/
├── index.html                 应用外壳（顶部栏、5 个视图、底部 MD3 导航、AI 面板、Sheet/Toast 容器）
├── manifest.webmanifest       WebNeo 自身的 PWA 清单
├── sw.js                      WebNeo 自身的 Service Worker（预缓存外壳 + 运行时缓存）
├── serve.py                   本地开发服务器（正确 MIME、无缓存）
├── icons/                     应用图标（源图 + 192/512/maskable PNG + apple-touch + favicon）
├── css/app.css                全部样式：MD3 设计令牌、移动优先响应式布局（断点 640 / 900 / 1000 / 1200）
├── js/
│   ├── app.js                 启动编排与全部业务胶水：路由、项目、文件、预览同步、设置、命令面板、打包表单
│   ├── md3.js                 Material You 动态配色：种子色 → 深浅色完整 MD3 令牌，写入 CSS 变量
│   ├── store.js               IndexedDB（webneo-db：projects / plugins / kv）+ localStorage 设置与回退
│   ├── ui.js                  图标、Toast、底部 Sheet、ActionSheet、md-dialog 封装、代码高亮、Markdown
│   ├── templates.js           4 个项目模板（空白 / MD3 / Flow 清单 / Markdown）、8 个 UI 片段、12 个可视化组件
│   ├── editor.js              Monaco 宿主：主题、模型管理、格式化、光标 / 保存快捷键
│   ├── mobile-cursor.js       移动端光标水滴：光标 / 选区下方可拖拽的水滴把手 + 快捷操作气泡（剪切 / 复制 / 粘贴 / 全选 / 撤销 / 重做 / 格式化）
│   ├── lsp.js                 浏览器内 LSP 层（HTML / CSS / JS·TS / JSON）：复用本地 Monaco 语言服务，按文件类型懒加载 worker
│   ├── preview.js             预览构建（内联本地 CSS/JS、控制台桥）、设备缩放、可视化运行时注入
│   ├── visual.js              可视化编辑器：选中信息、样式/内容/属性/组件面板、撤销重做、结构操作
│   ├── plugins.js             插件宿主（WebNeo.plugin API、生命周期、作用域存储）与 5 个内置插件
│   ├── ai.js                  SSE 流式 Chat Completions 客户端 + AIAssistant（Agent 工具循环、消息渲染）
│   ├── manifest.js            WebappManifest.json 读写：打包身份（工程类型 / 打包模式 / 包名 / 版本）与日期格式化
│   ├── build.js               纯前端 ZIP 打包（store 模式 + CRC32）、PWA 生成、图标 Canvas 绘制、导入解析
│   ├── zip-import.js          导入 ZIP 项目的读取器（STORED + DEFLATE，走 DecompressionStream）
│   ├── apk-core.js            纯函数 APK 核心：ZIP 读取 / STORED 重写（4 字节对齐）、APK Signature Scheme v2 签名、应用名替换、壳注入
│   ├── apk-axml.js            纯函数 AXML 编辑器：改写二进制 AndroidManifest.xml 的包名 / 版本 / 应用名
│   ├── apk-key.js             内嵌自签名 RSA-2048 密钥与证书（用于项目 APK v2 签名）
│   ├── apk.js                 浏览器端「打包为 APK」流程：拉取壳模板 → 注入项目 → 签名 → 下载
│   └── icons.js               内置 Material Symbols 图标集（187KB，按需取用）
├── plugins/
│   └── hello-webneo.js        可直接安装的示例插件（项目统计 + 插入页脚）
├── docs/
│   ├── PLUGIN_API.md          插件开发指南
│   └── screenshots/           界面截图（深色 / 浅色、桌面 / 移动端）
├── android/                   WebNeo 本体 Android 壳工程（纯 android.app.Activity + WebView，无 AndroidX）
│   ├── AndroidManifest.xml    包名 io.sinus.webneo，API 24+，INTERNET + REQUEST_INSTALL_PACKAGES 权限
│   ├── java/io/sinus/webneo/MainActivity.java
│   ├── res/                   主题、颜色、自适应图标（mipmap-anydpi-v26 + 各密度 mipmap）
│   └── webneo-release.jks     签名证书（口令 webneo2026，仅用于本地更新签名，勿公开）
├── android-shell/             项目 APK 打包用的通用 WebView 壳模板工程（包名 sbzy.sinus.webneo.app，应用名占位符）
├── tools/
│   ├── make_icons.py          从 icons/icon-source.png 生成各尺寸 PWA 图标
│   ├── build_shell_template.sh 免 Gradle 编译通用壳模板 → vendor/apk-shell/shell.apk
│   ├── build_apk_node.mjs     Node 端命令行打包项目 APK（复用浏览器同一条纯 JS 流程：壳模板 → 改清单 → 注入 assets/www → v2 签名）
│   ├── tmp_certcheck.mjs      临时调试脚本：查看 APK 条目与 v2 签名证书指纹（可删）
│   └── build_android.sh       免 Gradle 构建 APK（aapt2 → ecj/javac → d8 → zipalign → apksigner）
└── vendor/
    ├── monaco/vs/             Monaco Editor 0.52.2（AMD min 版，~14MB，含全部语言）
    ├── apk-shell/shell.apk    预编译的通用 WebView 壳模板（~81KB，全 STORED，供浏览器内注入项目后重新签名）
    └── md3/md3.bundle.js      @material/web 2.4.0 + labs（navigation-bar、card、badge 等）+ material-color-utilities
```

**关键实现说明**

- **零构建**：全部源码为原生 ES Modules，浏览器直接运行；第三方库已预先打包为静态资源放在 `vendor/`，运行时不需要网络。
- **Monaco 本地加载**：`index.html` 中通过 AMD `loader.js` + 自定义 `MonacoEnvironment.getWorkerUrl`（Blob `importScripts` 指向本地 `workerMain.js`）加载，Worker 内 `baseUrl` 指向 `vs/` 的上一级目录，HTML/CSS/JS/JSON 语言服务均可用，无任何 CDN 请求。
- **动态配色**：`js/md3.js` 使用 `material-color-utilities` 的 `themeFromSourceColor` 生成 `--md-sys-color-*` 全套令牌（含自定义 surface-container 层级），所有组件与自定义样式只引用这些令牌，因此换种子色 / 切换深浅色即刻全界面生效（包括 Monaco 主题）。
- **存储**：项目与插件记录存 IndexedDB（`webneo-db`），设置与插件私有存储存 localStorage；IndexedDB 不可用（如部分无痕模式）时自动回退到 localStorage。首次打开写入 5 个内置插件中的前 3 个并默认启用，其余（配色提取器、LSP 扩展示例）留在示例画廊中演示一键安装。
- **预览沙箱**：预览 iframe 使用 `sandbox="allow-scripts allow-modals allow-forms allow-popups allow-same-origin allow-downloads"` + `srcdoc`，父子通过 `postMessage` 通信（校验 `e.source`）；控制台与错误捕获通过注入的 runtime 完成；可视化模式额外注入选中高亮与元素信息 runtime。
- **可视化回写**：可视化编辑在 `iframe` 的 DOM 上实时操作并回传 `body.innerHTML`，主进程用 `DOMParser` 把它写回源 HTML 的 `<body>` 内，保留 `<head>` 与格式化；历史栈保存快照，支持撤销 / 重做。
- **AI Agent**：`js/ai.js` 手写 SSE 解析（兼容非流式返回；若接口不支持 `tools` 会自动去掉工具重试一次），最多 8 轮工具调用，文件操作工具直接走 `updateFile / createFile / deleteFile`，与手动编辑共享保存与预览刷新链路。
- **WebApp 打包**：`js/build.js` 内置无依赖 ZIP 写入器（store + CRC32 + UTF-8 文件名）；图标用 Canvas 按所选主题色绘制；生成的 `sw.js` 为 cache-first 预缓存，安装后离线可用。
- **项目 APK 打包**：`android-shell/` 预编译为 `vendor/apk-shell/shell.apk`（`aapt2 link` 时以 `--min-sdk-version 24 --target-sdk-version 34` 生成，未签名、所有条目 STORED 且 4 字节对齐；应用名在 `resources.arsc` 中用 28 字节等长占位符 `WebNeoAppNamePlaceholder0000` 占位）。`js/apk.js` 拉取模板后调用 `js/apk-core.js`：解析 ZIP、去掉旧中央目录 / EOCD、写入壳条目 + `assets/www/*` 项目文件（新条目逐条计算 4 字节对齐 extra field `0xD935`）、在 `resources.arsc` 中把占位符替换为项目名（同步修正 UTF-8 与 UTF-16 长度）、用 WebCrypto SHA-256 / RSA-PSS 生成 **APK Signature Scheme v2** 签名块并重写 EOCD，产物经 `apksigner verify`（v2 true）、`zipalign -c 4`、`aapt2 dump badging` 校验。输出包名固定 `sbzy.sinus.webneo.app`、图标为 WebNeo、v2-only 自签名（无 v1 签名，Android 7.0+ 可安装）。
- **Android 壳**：`MainActivity` 通过 `WebViewClient.shouldInterceptRequest` 把 `https://webneo.local/<path>` 映射到 APK 的 `assets/www/<path>`（按扩展名返回正确 MIME，保证 ES Modules / Worker / SW 可用且不依赖任何网络），开启 DOM Storage / Database，`textZoom` 固定 100%；`@JavascriptInterface` 暴露 `WebNeoAndroid.saveFile(name, base64, mime)`（API 29+ 写入 MediaStore `Download/WebNeo`，API 24–28 写入应用外部下载目录）；`js/ui.js` 的 `download()` 在检测到该桥时自动改走原生保存。返回键先调用 `window.__webneoBack()`（依次关闭 AI 面板、最上层 Sheet、回到项目页、回到入口文件），未消费再交给 WebView 历史 / 系统。

---

## 🧩 插件开发（30 秒版）

```js
WebNeo.plugin({
  id: 'my-plugin', name: '我的插件', version: '1.0.0', author: '你', icon: 'bolt',
  description: '一句话介绍',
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

在「插件」页点击「编写插件」或「从 .js 文件安装插件」即可安装；`plugins/hello-webneo.js` 是可直接安装的完整示例。完整 API 见 **[docs/PLUGIN_API.md](docs/PLUGIN_API.md)**。

---

## 📦 打包项目说明（APK / PWA WebApp）

项目页 / 编辑页「更多」/ 顶部栏点击「打包项目」（或命令面板「打包项目」），选择：

**① 打包为 APK**：在浏览器内使用`ZIP 重写 + v2 签名`的打包路线；后续会支持 `aapt2 → d8 → zipalign → apksigner` 全流程。直接在项目/build里输出 `<应用名>.apk`（约 180–200 KB），复制到 Android 手机安装即可（需在系统设置里允许浏览器 / 文件管理器「安装未知应用」）。说明与限制：

- 打包面板里可填写**应用名称 / 软件包名 / 版本名称 / 版本号**，WebApp 工程默认取根目录 `WebappManifest.json`；包名任意合法（如 `com.yourcompany.app`），多个项目 APK 之间不会互相覆盖。
- 应用图标为 WebNeo 图标；应用内页面通过虚拟 `https://webneo.local/` 从 APK 的 `assets/www/` 加载（入口由 `assets/www/.webneo-entry` 指定，支持 `native/index.html` 这类子目录入口），完全离线运行，除网络权限外不申请其他权限。
- 自签名（RSA-2048）且只有 APK Signature Scheme v2 签名，要求 Android 7.0+；产物会做结构自检（EOCD / 签名块 / 清单包名 / dex / assets）。
- 仅经过 `apksigner verify` / `zipalign -c 4` / `aapt2 dump badging` 静态校验，未在真机 / 模拟器上实际安装运行验证；在 WebNeo Android App 内打包时，APK 自动保存到系统「下载/WebNeo」目录（通过 `WebNeoAndroid.saveFile` 桥）。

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

- 所有项目、插件、设置都保存在**当前浏览器本地**（IndexedDB / localStorage），不会上传到任何服务器。
- AI 设置中的 API Key 只保存在本机 `localStorage`，请求由浏览器直接发往你配置的 Base URL。若服务商未开放浏览器跨域（CORS），连接会失败并给出提示——请选择支持浏览器直连的服务或自建代理网关。
- 没有遥测、统计或外部字体 / 脚本请求；WebNeo 运行时完全自包含。

## 🌐 本地部署的浏览器支持

推荐近两年的 Chrome / Edge（桌面与 Android）、Safari 16.4+（iOS / macOS）、Firefox 115+。移动端布局针对 390px 宽度优化，桌面端在 ≥1000px 时启用分屏预览与双栏可视化面板。

## 📄 第三方组件

| 组件 | 版本 | 许可 |
| --- | --- | --- |
| Monaco Editor | 0.52.2 | MIT |
| @material/web | 2.4.0 | Apache-2.0 |
| @material/material-color-utilities | 0.3.0 | Apache-2.0 |
| Material Symbols (Rounded, 400) | 0.51.0 | Apache-2.0 |

WebNeo 采用**MIT协议**，可直接用于个人与商业项目。