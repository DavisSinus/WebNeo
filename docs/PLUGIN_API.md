# WebNeo 插件开发指南

WebNeo 的插件就是一段纯 JavaScript：调用一次 `WebNeo.plugin({...})` 声明元信息与 `activate(ctx)` 即可。插件可以使用命令面板、编辑器工具栏、预览注入、生命周期钩子、AI 工具、项目文件读写与 UI 面板等能力。

> **安全模型（v1.6 Beta 2 起）**：插件代码运行在独立的沙箱 `<iframe sandbox="allow-scripts">`（唯一的源，不能访问 WebNeo 主页面、localStorage、`WebNeoAndroid` 桥）里，且该 iframe 带有严格 CSP（默认禁止一切网络请求）。插件与主程序之间只能通过 `postMessage` 的 RPC 通信，每一次调用都要按插件声明的 `permissions` 逐项鉴权：未授权的调用会被拒绝（首次还会弹出提示），不会静默成功。
>
> 请仍然只安装你信任的插件：权限表（尤其是 `network`）会告诉你它想要什么能力，安装 / 更新时也会弹出确认面板逐条列出所需权限。

## 1. 最小插件

```js
WebNeo.plugin({
  id: 'my-plugin',          // 唯一标识：小写字母、数字、连字符
  name: '我的插件',          // 显示名称
  version: '1.0.0',
  author: '你的名字',
  icon: 'extension',        // Material Symbols 图标名（见 js/icons.js）
  description: '一句话介绍这个插件能做什么。',
  permissions: ['ui', 'commands'],   // 权限声明：不写 = 老插件的「兼容模式」（除 network 外的全部权限，安装时会警告）；写 [] 表示不需要任何能力
  activate: function (ctx) {
    ctx.commands.register({
      id: 'hello',
      title: '打个招呼',
      icon: 'bolt',
      run: function () {
        ctx.ui.toast('Hello WebNeo!');
      }
    });
  }
});
```

- **安装**：在「插件」页点击「从 .js 文件安装插件」，或点击「编写插件」把代码粘贴进去点「安装并启用」。安装 / 更新前会**先静态解析 manifest（只读字面量，不执行任何插件代码）并弹出权限确认面板**，列出该插件声明的每一条权限；点「安装并启用 / 更新并启用」后才会真正加载执行。取消则什么都不运行。
- 也可以在代码里直接注册：`await pluginHost.installFromCode(code)`（返回 `{ ok, id, error, cancelled }`；默认弹确认面板，脚本化调用可传 `{ confirm: false }`）。
- 相同 `id` 再次安装会覆盖更新并重新激活。
- `activate` 的返回值如果是函数（或带 `dispose()` 的对象）会在停用 / 卸载时被调用（如果是异步生命周期，请返回 Promise<清理函数> 或直接返回清理函数）；沙箱被销毁时插件内所有定时器、监听都会随 iframe 一起消失。
- **同步读 + 异步调用**：主程序会把当前项目文件、编辑器文本、LSP 诊断、AI 配置等做成只读快照同步推给沙箱（按权限过滤），所以 `ctx.project.files / read() / list()`、`ctx.editor.getValue()`、`ctx.storage.get()`、`ctx.lsp.interface.problems()` 这类**读接口仍是同步返回**，只是读到的是最近一次快照（写操作或文件变化后主程序约 0.2 秒内推送更新）。而所有**会产生副作用的调用**（`ui.showPanel / confirm / prompt / copy / ai.ask / lsp.interface.registerProvider / project.write / editor.setValue …`）都是通过 `postMessage` 发给主程序的，写操作立即返回、结果通过快照 / 事件体现；需要返回值的（`showPanel / confirm / prompt / ai.ask / registerProvider`）返回 Promise，请 `await`。

## 2. `ctx` API 速查

### commands —— 命令面板
```js
ctx.commands.register({ id, title, icon, run })
ctx.commands.run('hello')     // 在插件内调用自己的命令（不带插件前缀）
```
注册后的命令以 `插件id.命令id` 出现在 `Ctrl/Cmd+K` 命令面板，并支持搜索。

### toolbar —— 代码编辑器工具栏按钮
```js
ctx.toolbar.add({ id, icon, title, label, run })
```
`label` 是按钮上显示的短文字，`title` 是长按 / 悬停提示。

### menus —— 菜单项
```js
ctx.menus.add({ id, title, icon, run })   // 预留：登记到主菜单
```

### preview.transform —— 改写预览 HTML
```js
ctx.preview.transform(function (html, opts) {
  // opts: { project, mode: 'preview' | 'export', htmlPath }
  // 返回新的 HTML 字符串；不会修改项目源码
  return html.replace('</head>', '<style>body{outline:2px dashed red}</style></head>');
});
```
每次重建预览（预览页、分屏预览）时按注册顺序执行。`mode === 'visual'` 时不会执行，以免干扰可视化编辑的坐标与选中逻辑。

### hooks.on —— 生命周期事件
```js
ctx.hooks.on('save', function (payload) { /* { project } */ });
ctx.hooks.on('preview', function (payload) { /* { project, mode } */ });
ctx.hooks.on('package', function (payload) { /* { project }，打包前触发 */ });
ctx.hooks.on('visualCommit', function (payload) { /* { project, path }，可视化编辑写回后 */ });
ctx.hooks.on('projectOpen', function (payload) { /* { project } */ });
ctx.hooks.on('lspProblems', function (snapshot) { /* { items, errors, warnings }，诊断变化时 */ });
```

### ai —— 扩展 AI 助手
```js
ctx.ai.configured                       // 布尔值：用户是否已配置 API Key
ctx.ai.registerTool({
  name: 'count_colors',                 // 实际注册为 `${插件id}__count_colors`
  description: '统计页面中十六进制颜色的数量',
  parameters: { type: 'object', properties: { path: { type: 'string', description: '文件路径' } }, required: ['path'] },
  execute: async function (args) {      // 可返回字符串（会作为工具结果回传给模型）
    const text = ctx.project.read(args.path) || '';
    return '共 ' + (text.match(/#[0-9a-fA-F]{6}\b/g) || []).length + ' 个颜色';
  }
});
ctx.ai.addQuick({ label: '统计配色', prompt: '用 count_colors 统计 index.html 里的颜色数量' });
ctx.ai.ask('帮我美化当前页面', { silent: true });   // 以编程方式向 AI 发问，返回 Promise<string>
```
插件注册的 AI 工具会在 Agent 模式下供模型调用（命名 `<插件id>__<name>`），快捷指令会出现在 AI 面板的快捷区。

### project —— 读写当前项目
```js
ctx.project.name            // 项目名
ctx.project.entry           // 入口 HTML 路径
ctx.project.files           // { path: content } 的浅拷贝
ctx.project.list()          // 所有文件路径
ctx.project.read(path)      // 文件内容（string | undefined）
ctx.project.write(path, content)   // 更新已有文件（或创建），自动同步 Monaco、保存并刷新预览
ctx.project.create(path, content)  // 新建文件（路径不合法会失败，返回 false）
ctx.project.remove(path)           // 删除文件
```

### editor —— 操作代码编辑器
```js
ctx.editor.activeFile()          // 当前打开的文件路径
ctx.editor.getValue()            // 当前编辑器内容
ctx.editor.setValue(text)        // 替换当前文件内容（走 updateFile，可撤销）
ctx.editor.insertText(text)      // 在光标处插入
ctx.editor.insertHtml(html, { at: 'smart' })   // 智能插入到当前 HTML 文件的 </body> 之前；at 省略则插入到光标处
ctx.editor.openFile(path)        // 切到「代码」页并打开该文件
ctx.editor.format()              // 格式化当前文件
```

### lsp —— LSP 对接（`ctx.lsp.interface`，需要 `lsp:read` / `lsp:write` 权限）

WebNeo 内置了 HTML / CSS / JavaScript(TypeScript) / JSON 四套语言服务（VS Code 同款、本地 worker、离线可用）。`ctx.lsp.interface` 是给插件用的对接层，分「读」和「写」两个方向；`ctx.lsp.xxx` 是 `ctx.lsp.interface.xxx` 的平级别名。

**读：状态、问题、订阅、格式化**
```js
ctx.lsp.interface.languages()               // ['html','css','javascript','typescript','json']
ctx.lsp.interface.activeModes()             // 已启动的内置服务：['html','css','ts','json']
ctx.lsp.interface.status()                  // { ready, active, errors, warnings, providers, languages }
ctx.lsp.interface.capabilities()            // { html: ['completion','hover','diagnostics','format','documentLinks'], css: [...], ... }
ctx.lsp.interface.problems()                // { items: [{ path, line, column, endLine, message, severity, code, source }], errors, warnings, byPath }
ctx.lsp.interface.problems('app.js')        // 只取单个文件
const off = ctx.lsp.interface.onProblems(function (snap) { /* { items, errors, warnings } */ }); // 返回取消订阅函数；插件停用时自动取消
await ctx.lsp.interface.ensure('css')       // 按语言名启动内置服务
await ctx.lsp.interface.ensure('app.js')    // 传文件路径则按后缀判断
await ctx.lsp.interface.format()            // 用语言服务格式化当前文件
await ctx.lsp.interface.format('styles.css')// 格式化指定文件（会切到该文件）
ctx.lsp.interface.providers()               // 查看本插件登记了哪些 provider
```

**写：给内置语言服务挂插件 provider**
```js
const h = ctx.lsp.interface.registerProvider('css', {
  id: 'my-rules',                      // 本插件内唯一
  triggerCharacters: ['-'],            // 可选：自动触发补全的字符（最多 8 个）
  provideCompletionItems: function (info) {
    // info: { path, content, language, line, column, offset, word }
    return [{ label: '--brand', kind: 'variable', insertText: '--brand', detail: '品牌色', documentation: '说明', replaceWord: false }];
  },
  provideHover: function (info) {
    // info 同上；返回 markdown 字符串或字符串数组，返回 null 表示不出
    return '**品牌色** · 由 my-plugin 提供';
  },
  provideDiagnostics: function (info) {
    // info: { path, content, language }，返回整个文件的问题列表（不是增量）
    return [{ line: 3, column: 5, endLine: 3, endColumn: 12, severity: 'warning', message: '不要写死颜色', code: 'no-hardcode' }];
  },
});
h.dispose();                            // 手动卸载；插件停用 / 卸载时会自动 dispose
ctx.lsp.interface.unregisterProvider('css', 'my-rules');   // 或按语言 + id 卸载
```

约定与边界：
- 语言只接受 `html` / `css` / `javascript` / `typescript` / `json`（`js`、`ts`、`htm`、`jsonc` 等别名自动归一）。
- 同一语言下 provider `id` 不能重复注册；同一插件可以挂多个语言、多个 provider，和内置语言服务**并行生效**（补全结果会合并）。
- `severity` 取 `'error' | 'warning' | 'info' | 'hint'`；`error` / `warning` 会计入标签条的「问题」徽标和问题清单（`source` 显示为 `plugin:<插件id>`），`info` / `hint` 只在编辑器里画波浪线、不进计数。
- 诊断在文件内容变化约 320ms 后整文件重算，单次返回全部问题；provider 回调抛错只会在控制台告警，不会影响编辑器。
- 悬停与补全说明按**纯文本 markdown** 渲染（`isTrusted` 恒为 `false`），插件无法借悬停注入 HTML。
- 也可以监听 `ctx.hooks.on('lspProblems', snapshot)`，在问题计数变化时收到汇总。

### ui —— 界面辅助（需要 `ui` 权限）
```js
await ctx.ui.toast(message, { type: 'success' | 'error', duration, icon })
await ctx.ui.confirm({ title, message, confirmText, danger })   // Promise<boolean>
await ctx.ui.prompt({ title, label, value, placeholder, hint, validate })   // Promise<string | null>
await ctx.ui.copy(text)                // 复制到剪贴板
ctx.ui.icon(name, cls)                 // 返回内联 SVG 字符串（同步，由主程序预置给插件）
ctx.ui.showPanel({ title, subtitle, content, onMount })  // 底部面板；onMount 可以是 async function (root, panel)
```
**关于 `showPanel`（v1.6 Beta 2 起）**：
- 插件不再拿到真实 DOM。`content` 是一段 HTML 字符串，主程序会先用白名单消毒（`js/sanitize.js`：剥离 `<script>`、`<iframe>`、`<form>`、内联事件 `on*`、`javascript:` 链接、`url()/expression()` 样式等），再渲染到主界面。
- `onMount(root, panel)` 里的 `root` 是一个**远程节点代理**：`await root.querySelector(sel)` / `await root.querySelectorAll(sel)` / `await el.getAttribute(name)` / `await el.setAttribute(name, value)` / `await el.removeAttribute(name)` / `await el.getText()` / `await el.setText(text)` / `await el.classList.add|remove|toggle(cls)` / `await el.on(event, handler)` / `panel.close()` / `panel.setTitle(t)` / `panel.setSubtitle(t)`。`event` 仅支持 `click / input / change / keydown / focus / blur`；`setAttribute` 不允许写 `on*` 事件属性以及 `srcdoc / href / src / style`。
- 事件回调里 `this` / 参数是远程节点代理，可用 `await el.getAttribute('data-x')` 读取状态。

### storage —— 插件私有存储（需要 `storage` 权限）
```js
await ctx.storage.get(key, defaultValue)
await ctx.storage.set(key, value)      // 任意可 JSON 序列化的值
await ctx.storage.remove(key)
```
实际键名为主程序 localStorage 中的 `webneo.plugin.<插件id>.<key>`；插件沙箱自己碰不到 localStorage。

### 其它
```js
ctx.refreshPreview()    // 立即刷新预览（需要 `ui` 权限）
ctx.refreshPlugins()    // 让插件页与工具栏重新渲染
ctx.log(...args)        // console.log('[plugin:<id>]', ...)
ctx.plugin              // { id, name, version, author, description, icon, sandboxed: true }
```

### 权限表（`permissions: [...]`）

| 权限 | 允许的 `ctx.*` 能力 |
| --- | --- |
| `ui` | `toast / confirm / prompt / copy / showPanel / icon` |
| `storage` | `storage.get / set / remove` |
| `project:read` | 同步快照：`project.name / entry / files / list() / read(path)`（当前打开的项目） |
| `project:write` | `project.write / create / remove`（仅当前项目） |
| `editor:read` | 同步快照：`editor.activeFile() / getValue()` |
| `editor:write` | `editor.setValue / insertText / insertHtml / openFile / format`、`lsp.interface.format` |
| `commands` | `commands.register`、`toolbar.add`、`menus.add` |
| `hooks` | `hooks.on`（生命周期事件：projectOpen / fileChange / previewRefresh / package / visualCommit / lspProblems 等） |
| `ai` | `ai.registerTool / registerQuickAction / ask` |
| `lsp:read` | `lsp.interface.problems / getLanguageAt` 等只读接口 |
| `lsp:write` | `lsp.interface.registerProvider`（注册补全 / 悬停 / 诊断提供者） |
| `network`（高风险） | 允许沙箱 iframe 里的 `fetch / XHR / WebSocket` 访问 `https: / http: / wss: / ws:`；不声明时沙箱 CSP 为 `connect-src 'none'`，**任何网络请求都会被浏览器直接拦截**（读取远程数据只能通过主程序提供的 `ai.ask` 等受控接口）。未写 `permissions` 的老插件兼容模式也不包含 `network`。 |

- 安装 / 更新时的确认面板会逐条列出上表里的权限；`network` 会以红色高风险样式单独标出。
- 每次 RPC 调用主程序都会再次校验权限：越权调用会被拒绝并返回 `null / undefined`（同时首次弹出一条「插件 xxx 没有 yyy 权限」提示），不会抛异常打断插件。
- 沙箱 iframe 只用 `sandbox="allow-scripts"`（没有 `allow-same-origin`），所以插件代码里访问 `localStorage`、`document.cookie`、`parent.document`、`window.WebNeoAndroid` 都会抛 `SecurityError`；想存数据请用 `ctx.storage.*`，想操作界面请用 `ctx.ui.*`。
- 想验证「静态解析不执行」：写一个顶层带 `alert()` 或修改 DOM 的探针，安装时先点「取消」，页面不会有任何反应；确认安装并启用后才会执行。

## 3. 完整示例：阅读进度条 + 插入页脚

内置的「LSP 扩展示例」插件（`id: lsp-extras`，可在插件页一键安装）演示了 `ctx.lsp.interface.registerProvider`：CSS 变量悬停、`<img>` 缺 alt 检查、`console.log` 提醒与自定义悬停。

仓库中的 `plugins/hello-webneo.js` 是一个可直接安装的示例：注册一个「项目统计」命令、一个「页脚」工具栏按钮，并监听 `package` 钩子。安装方法：插件页 →「从 .js 文件安装插件」→ 选择该文件。

## 4. 调试建议

- 打开浏览器开发者工具（桌面端）查看 `[WebNeo] plugin "xxx" failed to activate:` 之类的错误；插件激活失败会让开关保持报错状态，修复后重新安装即可。
- 插件面板里的 HTML 会先经过白名单消毒再渲染：`<script>`、`<iframe>`、`<form>`、内联事件和 `javascript:` 都会被剥离；拼接动态文本时仍请自行转义 `<`、`>`、`&`（尤其不要把 `<title>`、`<h1>` 等标签原文拼进模板，会被 HTML 解析器吞掉后续内容）。
- 插件在沙箱里跑，主页面开发者工具里看不到它的 `console.log`；调试时可以在插件里把日志写到面板上，或用 `ctx.log`（会转发到主控制台 `[plugin:<id>]`）。
- 需要样式时可复用 WebNeo 已有的类：`.docs-p`、`.chk-list / .chk-row / .chk-ic.ok / .chk-ic.bad / .chk-title / .chk-tip`、`.pal-grid / .pal-item`、`.vp-hint`、`.hint-box`、`.btn btn-tonal btn-sm` 等，或直接写行内样式。

## 5. AI 服务兼容性

内置 AI 助手调用任何 **OpenAI 兼容的 `/chat/completions`** 接口（DeepSeek、OpenAI、通义千问兼容模式或自建网关）。设置页可配置 Base URL、API Key、模型名与 Agent 开关；Agent 模式下模型通过 `list_files / read_file / write_file / delete_file` 与插件注册的工具直接读写项目文件。