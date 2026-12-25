# 📝 WebNeo 更新日志

## WebNeo Beta2 更新
- **LSP（HTML / CSS / JavaScript）**：直接复用本地 Monaco 自带的 VS Code 语言服务（`vscode-html-languageservice`、`vscode-css-languageservice`、TypeScript 5.4、`vscode-json-languageservice`），worker 全是本地文件，**完全离线**。HTML 有标签/属性补全、悬停、格式化、`<style>/<script>` 内嵌诊断；CSS 有属性与取值补全、颜色提示、语法/lint 诊断、格式化；JS 有基于类型语义的补全（`el.` 出 DOM 成员）、悬停签名、语义诊断（拼写、类型不匹配）、格式化。按文件类型**懒加载**：HTML/CSS/JSON 立刻起，5MB 的 TS 编译器等空闲时段再起，手机首屏不受影响。受LSP能力的添加，新增**问题清单**功能。标签条右侧出现「错误/警告」计数徽标（没有问题时自动隐藏），点开是整项目的问题列表（错误码、文件:行:列），点一条直接跳到对应位置；桌面工具条、手机「更多」菜单、命令面板也都能进。
- **插件 API 新增 LSP 对接层 `ctx.lsp.interface`**（CTX 平级别名 `ctx.lsp.*`）：
  - 读：`languages() / activeModes() / status() / capabilities() / problems(path?) / onProblems(fn) / ensure(lang|path) / format(path?) / providers()`；
  - 写：`registerProvider(lang, { id, triggerCharacters, provideCompletionItems, provideHover, provideDiagnostics })`，给 HTML / CSS / JavaScript / TypeScript / JSON 挂插件自己的补全、悬停、诊断，与内置语言服务并行，随插件停用自动卸载；`unregisterProvider(lang, id)` 可手动撤。
  - 约束：语言白名单；同语言 provider id 去重；回调异常隔离；悬停/补全说明强制纯文本 markdown（`isTrusted:false`）；诊断 `source` 标为 `plugin:<id>`、在问题清单里用 `esc` 转义渲染；`hooks.on('lspProblems', snapshot)` 可订阅诊断汇总。
  - 新增内置画廊插件「LSP 扩展示例」（`lsp-extras`）：CSS 变量悬停、`<img>` 缺 alt 警告、`console.log` 提醒、`console` 悬停。
  - 新文件（`updateFile/createFile`）也会即时建后台模型并跑诊断，JSON 文件同样纳入问题清单。
- 打开工程时会给所有 HTML/CSS/JS/JSON 建好后台模型，所以**没打开的文件报错也会出现在计数里**；非活动文件的内容改动同样会同步给语言服务。

- **平板端改用手机端 UI**：媒体查询从 `max-width:899px` 扩展为 `(max-width:899px), (pointer:coarse) and (max-width:1366px)`，桌面专属规则补上 `pointer:fine` 限定，JS 统一走 `isCompactLayout()`。于是 768–1366px 的触摸设备（iPad 竖/横屏等）拿到的是图标工具栏 + 抽屉文件树 + 胶囊标签 + 符号栏，没有桌面顶栏/底栏，也不再默认分屏预览。
- **可视化编辑在平板上保留「实时修改效果」**：`#view-visual` 依旧是"左预览 + 右样式面板"双栏（面板宽 380px，最多 42vw），点选预览里的元素、拖滑块改字号/颜色都即时生效；手机端仍是底部抽屉面板。
- **平板项目列表两列**：避免宽屏下卡片拉得过宽。
- 一些小字眼的细节。
- **以及一大堆大家可能已知但没上报的Bug和问题。**

## WebNeo Beta1 发布

WebNeo 的第一个版本；已支持**Web、Webapp开发，以及相对舒服的开发体验。**