# 📝 WebNeo 更新日志

## WebNeo Beta4 更新

### 新增功能
- **Neo Assistant 与统一 Harness 引擎**：内置 AI 助手全面升级为 Neo Assistant，支持多 API 服务商、多模型配置与单项目内多对话（不同项目对话隔离）；提供 Agent 权限模式（对话 / 按需询问 / 自动审批）、流式输出、停止生成、错误消息持久化保留、Token 消耗统计与上下文自动压缩。统一 Harness 引擎提供正常档与节俭档：正常档适合复杂 / 长任务 / 多文件修改，节俭档使用单入口 `qz_tool` 与精简上下文预算；两档均兼容 `QZ_CALL` / `QZ_CALL_QUOTED` 防注入。
- **服务商与模型设置界面重做**：全新的服务商列表、详情与模型设置底部表单，支持启用 / 停用服务商、设置当前默认模型，以及配置模型 ID、显示名称、上下文长度（32K / 128K / 200K / 256K / 1M / 2M 或自定义 K tokens）、支持图片输入、支持推理与推理档位（低 / 中 / 高 / 超高 / 极限）。模型操作菜单提供设为默认、关闭深度思考支持与从列表移除。
- **图片多模态与推理强度**：开启「支持图片输入」的模型可在对话中发送 PNG / JPG / WebP / GIF 图片（自动压缩并按 OpenAI 多模态格式发送，历史消息保留图片）；推理模型可在输入区切换推理档位并随请求传递 `reasoning_effort`。
- **Toolcall 工具管理与新增工具**：设置页新增 Toolcall 控制界面，可单独启用 / 禁用工具；新增 `build_project`（仅 WebApp 项目可打包 APK / PWA，Web 项目拒绝）、`visit_url`、`http_get / post / put / delete` 等工具，并支持插件注册工具。
- **独立终端页面**：终端改为独立页面，固定深色 Termux 风格，支持多会话标签切换；首页标题栏新增终端入口，编辑页终端入口移到运行按钮右侧；端口转发列表可直接打开对应的本地服务。
- **端口预览与本地服务调试**：预览菜单 / 终端可直接开启端口预览（需 Android 原生外壳），每个转发端口使用独立虚拟主机 `https://p<本地端口>.webneo.local/`，根路径资源、重定向与中文 / 空格路径均可正确代理到 `127.0.0.1`；修复在已有预览页面开启端口预览时导航被 WebView 丢弃的问题。
- **自定义导入字体**：设置 → 编辑器 → 字体支持导入 TTF / OTF / WOFF / WOFF2 字体文件（上限 16 MB），导入后立即应用并在列表展示格式、大小与删除按钮；字体元数据随设置保存，二进制存入 kv 存储，重启后自动恢复并等待字体加载完成后再初始化 Monaco。
- **语法高亮实时预览**：设置 → 语法高亮顶部新增「当前语法样式」预览卡片，实时展示当前主题（含 Monaco 内置主题与导入的自定义 JSON 主题）的背景、前景和注释 / 关键字 / 字符串 / 数字 / 属性等 token 配色，切换、导入或删除主题时即时更新。
- **编辑器工具栏与触控手感**：编辑页新增可隐藏的独立工具栏（搜索、选择颜色、选择文件路径、加密 / 编码、复制行、粘贴行、删除整行、清空行内容并保留空行、格式化）；水滴光标支持双击直接选中文本，优化选择文本、拖动选区和自动滚动的手感；文件路径选择界面适配文件图标并优先使用文件树 / 类 MT 管理器风格。
- **桌面端 VS Code 风格布局**：宽屏桌面端重做为 VS Code 风格外壳（活动栏 + 资源管理器 + 标签栏 + 分屏预览），手机 / 平板继续使用移动端布局；手机 / 平板标题栏除最左侧菜单按钮外全部右对齐。
- **FAB 统一视觉**：所有悬浮按钮统一为浅色微渐变超椭圆按钮，图标与底色适配深浅色模式。
- **创建项目页与项目卡片**：Web 项目移除「应用名字」字段，默认项目名改为「我的网页」；WebApp 项目在项目类型下方提供图标选择并强制创建 `icons` 文件夹；首页 Web 项目卡片不显示包名，WebApp 卡片读取 `WebappManifest.json` 中的包名。
- **设置页改版**：设置页升级为带搜索的设置中心与分类详情页；外观、编辑器、预览、AI 服务商、数据与关于 / 致谢分区管理；关于页、致谢页从设置进入后退出返回设置页；致谢页列出全部开源项目与资源。

### 修复问题
- **AI 功能修复**：模型选择重启后被重置、停用服务商仍出现在模型切换菜单、唯一服务商停用后仍可使用、设置页 Agent 开关与权限模式不同步、请求失败错误提示不持久化、模型可用推理档位未生效、支持图片输入开关未生效、上下文长度未参与预算计算、空接口地址仍静默请求 DeepSeek、`/chat/completions` 与 `/models` 地址重复拼接、模型 ID 校验与显示名提示等问题。
- **PHP 预览导航修复**：移除预览中拦截跳转到 `webneo.local` 的导航守卫，避免在 `document` 捕获阶段吞掉点击与表单提交事件，导致 PHP 同项目链接与表单无法走运行时请求。
- **端口预览修复**：修复 `srcdoc` 预览 iframe 切换到真实 URL 时导航被丢弃、根路径资源错误命中外壳资产或 404、上游重定向 `Location` 指向 `127.0.0.1` 无法在 WebView 打开、编码路径返回 400 等问题；原生 `shouldOverrideUrlLoading` 放行独立端口虚拟主机。
- **打包与菜单修复**：修复 PHP 项目无法打包 APK 的问题；修复纯 Web 项目菜单错误出现「编译为 APK」的问题，仅 WebApp 项目显示编译 APK 选项；修复 WebApp Manifest 除保护开关外未全部生效、编译界面输入未写入 Manifest 等问题。
- **编辑器与设置细节修复**：修复切换自定义高亮主题后下拉框显示空白、关闭 APP 后项目初始化异常、重启生成项目副本等问题；移除无项目时自动创建「我的第一个网页」的行为，并清理编辑页多余的新建文件按钮与项目编辑菜单中的新建 / 项目操作选项。
- **终端相关漏洞修复**：修复终端会话切换、页面占比、输入法弹出与返回键处理等问题。

### 体验优化
- 编辑器默认使用本地打包的 JetBrains Mono Regular，自动换行关闭、字号 12、Minimap 默认关闭；自动保存在 30 秒 / 1 分钟 / 3 分钟 / 5 分钟档位下按所选间隔生效。
- 预览页、可视化编辑与项目页面细节打磨：全屏可视化编辑去掉手机边框、点击组件后弹出对象调整台、预览卡尺入口移入可视化编辑更多菜单；设置页背景、堆叠标题、项目搜索框与选择菜单样式与整体风格统一。

## WebNeo Beta3.1 更新

### 修复问题
- **多格式图片识别与查看器修复**：按扩展名优先识别 `jpg / jpeg / jfif / png / apng / gif / webp / bmp / avif / ico / svg` 等图片格式，修复图片查看器无法打开 png、jpg、webp 等图片的问题；文件树中的图片节点直接显示图片本身作为缩略图，加载失败时使用默认极简相册图标，加载成功后再替换为原图。
- **HTML 图片引用与预览资源修复**：修复 HTML 文件通过 `src` 引用项目内图片时无法显示的问题；预览会重写 `<img> / srcset`、CSS `url() / @import`、内联 `style`、favicon、`video poster`、`source / object / embed`、本地字体与 SVG `<use>` 等本地资源引用；ZIP 导入保留图片、字体等二进制资源。
- **SVG 源码编辑**：编辑 SVG 文件时新增小 FAB，可在画面预览与 XML 源码编辑之间切换。
- **可视化编辑基础属性补全**：补全宽度、高度、上下左右内外边距等基础样式属性的修改；修复可视化编辑保存样式后背景图丢失的问题。
- **PHP 页面可视化编辑**：修复 PHP 文件下无法使用可视化编辑的问题；支持修改静态 HTML 的样式、属性与静态文本并准确写回 `.php` 源文件，同时保留 `<?php ... ?>`、`foreach`、`<?= ... ?>` 等 PHP 代码；动态 PHP 输出元素以及结构增删、移动会被拦截并提示，撤销 / 重做会重新执行 PHP 渲染。
- **预览页跳转防护**：预览页检测到跳转目标为 `https://webneo.local/` 时拒绝进入，并退回原来的项目网页。

### 调整UI界面
- **编辑器默认设置调整**：默认字体大小改为 12 px，自动换行默认关闭；Minimap 移除「自动」档，只保留「显示 / 隐藏」并默认关闭；自动保存新增 30 秒 / 1 分钟 / 3 分钟 / 5 分钟四个间隔档位，默认 1 分钟。
- **关于页版本信息**：版本号更新为 Beta 3.1，关于页写明「这是 WebNeo Beta 3 的紧急修复版本」。

### 优化用户体验
- **自动保存行为完善**：自动保存开关现在真正生效——开启时按所选间隔自动写入本机数据库；关闭后不再自动保存，只在手动保存、切换 / 退出项目或页面隐藏时保存，避免每次编辑都立即写入。
- **旧设置平滑迁移**：升级后若检测到仍为旧版默认值（字体 14 px、自动换行开启、Minimap 自动），会一次性迁移为新的默认设置并保留用户自行修改过的值，之后再次修改不会被重置。
- **资源加载细节**：文件树图片缩略图与预览本地资源统一走安全的本地引用重写，减少离线预览缺图和相对路径失效问题。
- **仓库文件补齐**：补充 MIT `LICENSE` 文件。

## WebNeo Beta3 更新

### 新增 PHP 开发支持
- **内置 PHP 8.4 运行时（php-wasm）**：本地内置 `vendor/php-wasm`，按需懒加载、无需联网；只要项目里包含 `.php` 文件，预览就会交给真实的 PHP 执行，支持 `include / require`、`$_GET / $_POST / $_COOKIE / $_SESSION`、`echo`、函数与类等 PHP 语法。
- **表单、会话与 PDO 数据库**：POST 表单提交、服务端校验、Cookie 会话与登录态都能在预览里跑通；PDO 驱动接入本地 pglite（数据存 IndexedDB），可做增删改查演示。
- **4 个 PHP 工程模板**：PHP 空白文件、表单提交与服务器端验证、PDO 简易用户管理、会话登录与受保护页面（含 `dashboard.php` 访问拦截）。
- **PHP 语言服务**：Monaco 编辑器新增 PHP 补全、函数签名/悬停提示与实时诊断（语法错误、未定义变量等），诊断结果同步进入「问题清单」，点问题可直接跳到对应代码位置；PHP 模板与文件树使用专属 PHP 图标。

### 调整UI界面
- **首页项目卡片 P2 重做**：极简卡片布局，左侧彩色强调色条 + 圆角渐变图标（Web 项目蓝青渐变、WebApp 项目绿色安卓机器人），只保留项目名、日期等核心信息；深色模式使用独立的深色渐变与底纹配色，图标对比度也更清楚。
- **全新 Logo 与启动页**：应用图标、Android 桌面图标、启动页图标、PWA 图标、favicon 与关于页头像全部换成新版蓝色 W Logo；启动页精简为只保留透明 Logo 居中（深色模式带蓝色光晕），移除了 WebNeo 标题、加载提示与底部文字。
- **首页抽屉菜单精简**：Logo 缩小为 38×38，副标题改为「手机端网页 IDE」；移除「关于」入口，菜单只保留「插件管理 / 插件手册 / 导入 ZIP 项目」。关于内容改为独立页面，可从设置页或命令面板进入。
- **独立设置页**：从原来的弹层改为完整设置页，集中管理外观（浅色 / 深色 / 自动、MD3 主题色与自定义取色）、编辑器、预览、AI 服务商配置与连接测试、数据导出 / 清空、关于与版本信息。
- **设置页新增「感谢项目及相关资源」入口**：新增独立致谢页面，集中列出 WebNeo 使用的全部开源项目与设计资源（Monaco Editor、VS Code 语言服务、TypeScript、@material/web、Lit、Material Color Utilities、Material Symbols、php-wasm、WeakerMap、PHP 8.4、PGlite、PostgreSQL、Android Open Source Project），并展示由 **Colin Viebrock** 设计、采用 **Creative Commons Attribution-ShareAlike 4.0（CC BY-SA 4.0）** 协议发布的纯文字 **PHP Logo**（不带椭圆底）及其署名；许可证标签可点击查看协议原文。
- **自定义高亮主题**：设置里新增 Monaco 语法高亮主题选择，支持导入自定义 JSON 主题（`base / rules / colors`），导入后自动校验并应用，可随时切换或删除。
- **可视化编辑界面调整**：手机端可视化编辑改为全屏、去掉手机边框；标题栏提供撤销 / 重做 / 更多菜单（AI 助手、刷新、预览卡尺、打开对象调整台）；选中元素后弹出底部对象调整台（样式 / 内容 / 属性 / 组件）；平板端继续保留“左预览 + 右属性面板”的双栏实时编辑布局。
- **新增预览卡尺**：普通预览页和可视化编辑都可以打开卡尺模式，拖动测量元素或页面区域的实际像素尺寸（显示 `宽 × 高 px`），带十字辅助线与退出按钮。
- **项目排序菜单**：首页排序改为底部菜单，可按「名称」或「更改时间」排序，右侧显示当前方向（A-Z / Z-A、新→旧 / 旧→新），下方提供「反转顺序」开关并即时重排；移除了旧的「大小」排序。
- **插件源码预览配色同步**：插件源码弹层里的预览框会跟随当前选择的 Monaco 编辑器高亮主题（WebNeo 默认明暗、VS Dark、VS Light、高对比黑、高对比浅以及导入的自定义主题），背景、文字、边框和关键字 / 字符串 / 注释 / 数字等语法配色都与编辑器保持一致。

### 优化用户体验
- **PHP 预览加载页**：手机预览与桌面分屏在加载 PHP 页面时显示 MD3 风格加载页（紫色 PHP 图标、文件名、「正在加载 PHP 页面」和线性无定进度条）；加入短暂延迟显示与最短展示时长，避免快速加载时闪屏，加载完成或出错后平滑切换。
- **项目卡片信息更准确**：首页 Web 项目不再显示无意义的包名，WebApp 项目读取并显示 `WebappManifest.json` 里的 `packageName`，修改 Manifest 后首页会同步更新。
- **PHP 诊断接入问题清单**：PHP 语法错误、未定义变量等会和其他语言一起进入问题清单；标签栏右侧的错误 / 警告计数徽标实时更新，没有问题时自动隐藏，点问题可直达对应文件与行列。
- **排序与视图细节**：排序菜单里的反转开关点击后立即重排，方向标签同步更新；切换深浅色后首页卡片、编辑器高亮与插件源码预览会即时切换配色，切换主题色会即时刷新整套 MD3 界面。
- **PHP 模板与文件树细节**：PHP 模板在模板选择页单独分组展示，文件树、标签页和模板卡片统一使用 PHP 专属图标，便于区分普通网页项目与 PHP 项目。

## WebNeo Beta2 更新

### 原生 Android 重构与本地能力
- **标准 Android 工程结构**：仓库改为原生 Android 工程布局（`settings.gradle` / `build.gradle` / `app/build.gradle`、`app/src/main/{AndroidManifest.xml,java,res,assets}`），前端 IDE 核心（Monaco、预览、可视化、插件、AI、LSP、打包）整体放进 `app/src/main/assets/www` 并在 WebView 中运行；旧的「PWA + IndexedDB 壳」由原生宿主 Shell 取代，包名仍为 `io.sinus.webneo`，versionCode 8。
- **本地文件系统**：使用 `filesDir/workspace` 沙盒工作区，提供 `fs.*`（list / stat / readText / writeText / readBase64 / writeBase64 / mkdir / rename / copy / remove / tree / usage），包含路径清洗与 canonical 防穿越。
- **本地存储与数据迁移**：项目拆成真实文件（`store/projects/<id>/project.json + files/ + binaries/`），插件与 kv 保存为 JSON 文件，设置保存为 `settings.json`；首次原生启动自动从旧 IndexedDB / localStorage 迁移一次；API Key 改由 **Android Keystore**（AES-256-GCM，密钥不可导出）封存。
- **进程与终端**：`proc.*` 通过 `/system/bin/sh` 执行与后台托管，支持流式 `proc.output` / `proc.exit`；`term.*` 通过管道驱动交互式 sh（无 PTY，行模式）；代码页「⋮ 更多操作 → 终端」新增面板，支持新建会话、快捷键、清屏与后台保活。
- **端口转发**：`port.*` 在 `127.0.0.1` 上转发到本机服务端口，WebView 内通过 `https://webneo.local/__port/<本地端口>/` 代理访问（仅 GET / HEAD）。
- **权限与生命周期**：`perm.*` 管理通知与安装未知应用权限；`lifecycle.*` 提供 start / resume / pause / stop / trim / destroy 事件；支持可选的前台保活服务 `HostService`（Android 14+ `specialUse` 类型）。
- **统一宿主桥**：新增 `window.WebNeoHost` 的 `init(token)` 握手、`invoke`（异步）/ `callSync`（白名单同步）与 `window.__webneoHostEmit` 事件回推；启动令牌经 URL 片段一次性下发并立即抹除。前端新增 `js/host.js` 统一封装 `Host.*`，`store.js / ui.js / app.js` 只依赖它；浏览器打开时 `Host.native=false` 自动回退原有 IndexedDB / WebCrypto / `<a download>` 实现。
- **文档与构建调整**：新增 `docs/NATIVE_SHELL.md`（协议、方法清单、存储布局、限制与安全边界）；`serve.py` 根目录改到 `app/src/main/assets/www`；`tools/build_android.sh` 直接编译 `app/src/main/java` 与 `app/src/main/assets`（仍免 Gradle，签名凭据只走环境变量）。
- **验证说明**：原生部分已完成编译、静态校验与前端模拟宿主回归，但未在真机或模拟器上运行验证。

### 新增 LSP 与问题清单
- **HTML / CSS / JavaScript 语言服务**：直接复用本地 Monaco 自带的 VS Code 语言服务（`vscode-html-languageservice`、`vscode-css-languageservice`、TypeScript 5.4、`vscode-json-languageservice`），worker 全部为本地文件，完全离线。HTML 支持标签 / 属性补全、悬停、格式化与 `<style> / <script>` 内嵌诊断；CSS 支持属性与取值补全、颜色提示、语法 / lint 诊断与格式化；JS 支持基于类型语义的补全（`el.` 出 DOM 成员）、悬停签名、语义诊断（拼写、类型不匹配）与格式化。
- **按需懒加载**：HTML / CSS / JSON worker 立即启动，5MB 的 TypeScript 编译器等在空闲时段再启动，避免影响手机首屏。
- **问题清单**：标签栏右侧显示「错误 / 警告」计数徽标（没有问题时自动隐藏），点开可查看整项目的问题列表（错误码、文件:行:列），点击任意问题可直接跳到对应位置；桌面工具条、手机「更多」菜单与命令面板均可进入。
- **全项目后台模型**：打开工程时会为所有 HTML / CSS / JS / JSON 建好后台模型，因此未打开文件的报错也会计入数量；非活动文件的内容改动同样会同步给语言服务。
- **插件 LSP 对接层**：新增 `ctx.lsp.interface`（`ctx.lsp.*`），支持读取 `languages() / activeModes() / status() / capabilities() / problems(path?) / onProblems(fn) / ensure(lang|path) / format(path?) / providers()`；支持写入 `registerProvider(lang, { id, triggerCharacters, provideCompletionItems, provideHover, provideDiagnostics })` 与 `unregisterProvider(lang, id)`，为 HTML / CSS / JavaScript / TypeScript / JSON 挂载插件补全、悬停与诊断，与内置语言服务并行并在插件停用后自动卸载。
- **插件 LSP 约束**：语言白名单、同语言 provider id 去重、回调异常隔离；悬停 / 补全说明强制纯文本 markdown（`isTrusted:false`）；诊断 `source` 标记为 `plugin:<id>`，在问题清单里用 `esc` 转义渲染；可通过 `hooks.on('lspProblems', snapshot)` 订阅诊断汇总；新文件（`updateFile / createFile`）会即时建后台模型并运行诊断，JSON 文件同样纳入问题清单。
- **LSP 扩展示例插件**：内置画廊插件「LSP 扩展示例」（`lsp-extras`），演示 CSS 变量悬停、`<img>` 缺 alt 警告、`console.log` 提醒与 `console` 悬停。

### 安全加固
- **插件沙箱与权限模型**：插件运行在独立沙箱 iframe（`sandbox="allow-scripts"`、无同源、自带严格 CSP 默认禁网），与主程序只通过 `postMessage` RPC 通信并按 `permissions` 逐项鉴权；安装前静态解析 manifest（不执行代码）并弹出权限确认面板；插件面板 HTML 使用白名单消毒。
- **接口与数据安全**：页面与 Android 壳下发 CSP，4 个预览 iframe 去掉 `allow-same-origin`；Android 桥调用需一次性随机令牌；AI `write_file / delete_file` 仅限当前打开的项目且每次弹窗确认；API Key 改为 WebCrypto（AES-GCM）加密存储，导出数据不包含 Key；ZIP 导入加入路径清洗、条目数与体积上限。
- **构建安全**：签名 keystore 移出仓库，构建脚本去掉默认口令（须通过 `WEBNEO_KS` / `WEBNEO_KS_PASS` 环境变量提供）。详细说明见 README「安全边界（说实话）」与 `docs/PLUGIN_API.md`。

### 调整UI界面
- **平板端改用手机端 UI**：媒体查询从 `max-width:899px` 扩展为 `(max-width:899px), (pointer:coarse) and (max-width:1366px)`，桌面专属规则补上 `pointer:fine` 限定，JS 统一走 `isCompactLayout()`；768–1366px 的触摸设备（如 iPad 竖屏 / 横屏）使用图标工具栏 + 抽屉文件树 + 胶囊标签 + 符号栏，不再显示桌面顶栏 / 底栏，也不再默认分屏预览。
- **平板可视化编辑保留实时修改**：`#view-visual` 继续采用「左预览 + 右样式面板」双栏布局（面板宽 380px，最多 42vw），点选预览元素、拖动滑块修改字号或颜色均可即时生效；手机端仍使用底部抽屉面板。
- **平板项目列表两列**：避免宽屏下项目卡片被拉得过宽。

### 优化用户体验
- **细节与 Bug 修复**：调整若干文案小细节，并修复一批已知但未上报的 Bug 与问题。

## WebNeo Beta1 发布

### 初始发布
- **Web 与 WebApp 开发**：WebNeo 的第一个版本，已支持 Web、WebApp 开发，以及相对舒服的开发体验。
