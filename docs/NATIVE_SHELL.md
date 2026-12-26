# WebNeo 原生宿主 Shell 与 JSBridge（Native Shell + JSBridge）

从本轮起，WebNeo 是一个**原生 Android 工程**（标准 Gradle 目录布局，可被 Android Studio 直接打开），不再是
「PWA + IndexedDB 壳」。拆分原则：

| 层 | 位置 | 职责 |
| --- | --- | --- |
| **前端 IDE 核心** | `app/src/main/assets/www/`（`index.html`、`js/`、`css/`、`vendor/`…） | 编辑器（Monaco）、预览、可视化编辑、插件系统、AI 工具、LSP、打包 —— 尽量原样复用，跑在 WebView 里 |
| **原生宿主 Shell** | `app/src/main/java/io/sinus/webneo/` | 文件系统、项目/键值存储、进程运行时、终端、端口转发、权限、生命周期、密钥库、下载/安装 |
| **Bridge API** | 同一个 `window.WebNeoHost` 对象（`bridge/NativeBridge.java` + `js/host.js`） | 前端只通过统一接口调宿主，不再直接依赖浏览器存储 / 能力 |

浏览器里直接打开（`python3 serve.py`）仍然可用：`Host.native === false`，存储回退到 IndexedDB / localStorage，
密钥库回退到 WebCrypto —— 原有 PWA 形态完整保留，方便开发调试与静态托管。

---

## 1. 工程结构

```
app/src/main/
├── AndroidManifest.xml          包名 io.sinus.webneo，versionCode 9 / versionName Beta3
├── java/io/sinus/webneo/
│   ├── MainActivity.java        WebView 宿主：资产服务、/__port/ 代理、文件选择、返回键、生命周期/权限回调
│   ├── bridge/NativeBridge.java window.WebNeoHost 的 @JavascriptInterface 实现
│   ├── shell/WebNeoShell.java   宿主门面：方法分发、同步/异步回复、事件推送、下载/安装/Intent
│   ├── fs/WorkspaceFs.java      沙盒工作区文件系统（filesDir/workspace）
│   ├── fs/ProjectStore.java     项目存储（store/projects/<id>/…，真正的文件落盘）
│   ├── fs/KvStore.java          plugins / kv 的 JSON 文件存储
│   ├── fs/PathGuard.java        路径清洗与防穿越
│   ├── crypto/SecretVault.java  Android Keystore AES-256-GCM 密钥库
│   ├── proc/ProcessManager.java /system/bin/sh 的 exec / spawn / list / kill
│   ├── term/TerminalManager.java 管道驱动的交互式 sh 会话
│   ├── net/PortForwardManager.java 127.0.0.1 TCP 转发 + HTTP 代理
│   ├── perm/PermissionManager.java 通知 / 安装未知应用 运行时权限
│   ├── service/HostService.java 可选前台保活服务（specialUse FGS）
│   └── util/Json.java           JSON / IO 小工具
├── res/                         主题、颜色、启动背景、通知图标、各密度 mipmap
└── assets/www/                  前端 IDE 核心
```

`settings.gradle` / `build.gradle` / `app/build.gradle` 描述同一套源码（AGP 7.4.2，纯 framework，无第三方依赖）。
没有 Gradle 时 `tools/build_android.sh` 直接编译 `app/src/main/java/**.java`、链接 `app/src/main/res`、把
`app/src/main/assets` 打进 APK（需要 `ANDROID_HOME`、`WEBNEO_KS`、`WEBNEO_KS_PASS`，详见 README「安装 Android APK」）。

---

## 2. 协议

WebView 启动时把本次启动的一次性令牌放到 URL 片段 `#__wt=<32位hex>`，`index.html` 头内联脚本读取后立刻
`history.replaceState` 抹掉，并调用 `WebNeoHost.init(token)` 完成握手。**握手成功前，宿主拒绝一切调用**
（`EAUTH`）；沙盒预览 / 插件 iframe 是不透明源，读不到令牌，无法完成握手。

```js
// 异步调用（除白名单外的所有方法）→ Promise<result> / reject({code, message})
window.WebNeoHost.invoke(method, JSON.stringify(params), callbackId)
// 原生回复：window.__webneoBridgeReply(callbackId, ok, jsonString)

// 同步调用（仅白名单）：settings.load / settings.save / system.info / capabilities / lifecycle.state / store.get
JSON.parse(window.WebNeoHost.callSync(method, JSON.stringify(params)))  // → {ok, result} | {ok:false, error:{code,message}}

// 原生 → 前端事件
window.__webneoHostEmit(JSON.stringify({ type, ts, ...payload }))
// 事件类型：term.data / term.exit / proc.output / proc.exit / lifecycle / perm.result
```

前端统一入口是 `js/host.js`（`import { Host } from './host.js'`），所有调用都带命名空间，例如
`Host.fs.writeText(path, text)`、`Host.proc.exec('ls -la')`、`Host.term.create()`、`Host.port.forward(8080)`。

`index.html` 头内联脚本还负责：`window.__webneoHostBoot()` 握手 + 同步预取 `settings.load` 到
`window.__webneoNativeSettingsRaw`；以及事件缓冲队列（页面模块加载前到达的事件在 `Host.on()` 注册时回放）。

---

## 3. 方法清单

| 命名空间 | 方法 | 说明 |
| --- | --- | --- |
| system | `system.info` / `system.setTheme {theme}` / `ui.toast {message}` / `capabilities` | 宿主信息（版本、SDK、ABI、工作区路径）、系统栏深浅色、原生 Toast、能力清单 |
| settings | `settings.load` → JSON 字符串 \| null；`settings.save {json}` | `filesDir/settings.json`（同步白名单） |
| store | `store.getAll/get/put/delete/clear {store, key?, value?}` | `projects` → `ProjectStore`；`plugins`、`kv` → `KvStore` |
| fs | `fs.list/stat/exists/readText/writeText/readBase64/writeBase64/mkdir/rename/copy/remove/tree/usage` | 仅限 `filesDir/workspace` 沙盒；相对路径，拒绝绝对路径 / `..` / 控制字符；文本 ≤16MB，二进制 ≤48MB |
| proc | `proc.exec {cmd, cwd?, env?, timeoutMs?}` → `{exitCode, stdout, stderr, timedOut, durationMs}`；`proc.spawn`、`proc.list/get/kill` | `/system/bin/sh -c`，输出流式事件 `proc.output`，退出 `proc.exit`；最多 16 个后台进程 |
| term | `term.create {cwd?, cols?, rows?}`、`term.write {id, data}`、`term.resize`、`term.kill`、`term.list` | 交互式 `/system/bin/sh -i`；数据 `term.data`，退出 `term.exit` |
| port | `port.forward {targetPort, targetHost?='127.0.0.1', localPort?}`、`port.list`、`port.remove {id}` | 只允许转发到回环地址；返回 `{localPort, url: https://webneo.local/__port/<localPort>/, …}` |
| perm | `perm.status`、`perm.request {name}`、`perm.openSettings {kind}` | `notifications`（POST_NOTIFICATIONS，API 33+）、`installPackages`（安装未知应用）；`kind`: app / notifications / install |
| lifecycle | `lifecycle.state`、`lifecycle.keepAlive {enabled, title?}` | 宿主状态 + 可选前台保活服务 |
| crypto | `crypto.available`、`crypto.seal {plain}` → `{v:1, iv, ct, fp, vault:'android-keystore'}`、`crypto.open {iv, ct}`、`crypto.fingerprint {plain}` | Android Keystore AES-256-GCM，密钥不可导出 |
| file/app/intent | `file.saveDownload {name, base64, mime}`、`app.installApk {name}`、`intent.open {uri}` | 写入系统「下载/WebNeo」（API 29+ 走 MediaStore）、拉起安装器、打开外部 URI |

错误码：`EAUTH`（未握手）、`ENOTSYNC`（非同步白名单方法被 `callSync` 调用）、`EARG`、`EPATH`、`ENOENT`、
`EIO`、`ETOOBIG`、`ELIMIT`、`EEXEC`、`ENET`、`ECRYPTO`、`ENOTSUP`、`EINTERNAL`；浏览器回退时前端侧为 `ENOTNATIVE`。

---

## 4. 存储布局（取代 IndexedDB）

```
/data/data/io.sinus.webneo/files/
├── settings.json                应用设置（API Key 只存 Keystore 密文 apiKeyEnc）
├── store/
│   ├── projects/<id>/project.json   项目元数据（名称、类型、入口、打开标签、dirs、binaryMeta…）
│   │                    /files/…    文本文件，真实文件（按目录还原）
│   │                    /binaries/… 二进制（build/*.apk、图标……）真实字节
│   ├── plugins/<pluginId>.json      已安装插件记录
│   └── kv/<key>.json                键值（如迁移标记）
└── workspace/                   文件系统沙盒 + 终端 / 默认工作目录
```

前端 `js/store.js` 对上层保持同一套 `db.getAll/get/put/delete/clear` 接口：

- **原生模式**（`Host.native`）→ 走 `store.*`；首次启动会把旧 IndexedDB（`webneo-db`）里的项目与插件**迁移一次**
  到原生存储（标记 `kv/__webneo_native_migrated__`），并把旧 `localStorage['webneo.settings.v1']` 迁移为
  `settings.json`（明文 Key 不会写入原生设置文件）。
- **浏览器模式** → 保持原 IndexedDB + localStorage + WebCrypto 实现。
- **API Key**：原生模式下由 Android Keystore 封存（`crypto.seal/open`），`settings.json` 只有 `{iv, ct, fp, vault:'android-keystore'}`；
  旧浏览器 WebCrypto 密文无法用 Keystore 解开，升级后重新填一次 API Key 即可。

---

## 5. 终端面板与端口转发

原生模式下，「代码页 ⋮ 更多操作」会多出 **终端** 项（`js/terminal.js`）：

- 打开即创建交互式 `sh` 会话（工作目录 = `filesDir/workspace`），输入行回车发送；支持 `Ctrl+C`、`Tab`、`↑/↓`、清屏、新建会话。
- **转发端口**：例如先在终端里 `python3 -m http.server 8080`（若设备有 python），再点「转发端口」填 8080，
  宿主在 `127.0.0.1:<随机本地端口>` 监听并映射到 `127.0.0.1:8080`，同时在 WebView 中把
  `https://webneo.local/__port/<本地端口>/…` 代理到该端口（仅 GET / HEAD，响应体上限 32MB），可直接在预览 iframe 里打开。
- **后台保活**：调用 `lifecycle.keepAlive(true)` 启动 `HostService` 前台服务（Android 14+ 使用 `specialUse` 类型，
  通知渠道「WebNeo 宿主」，API 33+ 会先请求通知权限）。

限制（如实说明）：

- Android 没有公开的 PTY API，终端是**管道驱动的行模式 shell**（`term.create` 返回 `pty:false`）：REPL、构建脚本、
  `ls/cat/echo/grep` 等可用；`vim`、`top` 这类全屏 TUI、依赖 TTY 的程序不可用。
- 进程与终端运行在应用自己的 uid 下，只能访问应用私有目录与系统允许的路径（Toybox 命令集，设备上不一定有 python/node）。
- 端口转发只绑定回环地址 `127.0.0.1`，不对外网/局域网开放；HTTP 代理仅 GET/HEAD。
- 没有 Gradle 的本仓库环境只做了编译 + 静态校验 + 前端（浏览器 / 模拟宿主）回归，**未在真机或模拟器上运行过这些原生能力**。

---

## 6. 权限与生命周期

- `AndroidManifest.xml` 声明：`INTERNET`、`REQUEST_INSTALL_PACKAGES`、`POST_NOTIFICATIONS`、`FOREGROUND_SERVICE`、
  `FOREGROUND_SERVICE_SPECIAL_USE`，服务 `io.sinus.webneo.service.HostService`（`exported=false`，`foregroundServiceType="specialUse"`）。
- `MainActivity` 把 `onStart / onResume / onPause / onStop / onTrimMemory / onLowMemory / onDestroy` 上报为 `lifecycle` 事件
  （payload `{state, keepAlive}`），`onDestroy` 时宿主杀掉全部进程 / 终端 / 转发并停止前台服务。
- 运行时权限经 `Host.perm.request('notifications')` 阻塞等待系统弹窗结果（最长 90s，跑在 bridge 工作线程，不阻塞 UI），
  结果同时推 `perm.result` 事件。

---

## 7. 安全边界（沿用并扩展 Beta2 加固）

- 桥整体受**启动令牌握手**保护（`init` 常量时间比较），`invoke/callSync` 未握手一律 `EAUTH`；令牌只出现在顶层页面 URL 片段并被立即清除。
- `fs.*` 只能触达 `filesDir/workspace`，`PathGuard` 规范化并校验 canonical 路径前缀；`store` 的 id / key 限定安全字符集；
  项目文件写入走 `canonical` 前缀校验。
- `port.forward` 只接受 `127.0.0.1 / localhost / ::1` 目标；代理路径拒绝空格 / CRLF，仅 GET/HEAD。
- `proc.exec` / `term` 在应用 uid 的沙盒内运行（与旧壳同级权限），输出有上限（exec 每流 512KB，spawn/term 环形缓冲）。
- 文件名清洗后再写入 Downloads，保留 Beta2 的 MediaStore `IS_PENDING` 流程与「取最新一行」修复。
- 页面 CSP、预览 iframe 无 `allow-same-origin`、插件沙箱与 `permissions` 模型保持不变（见 README「安全」）。