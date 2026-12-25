// WebNeo · plugin host (JavaScript plugins), built-in registry & plugin manager UI
import { icon } from './icons.js';
import { esc, toast, openSheet, confirmDialog, copyText, download, highlightCode } from './ui.js';
import { db, uid } from './store.js';
import { UI_SNIPPETS } from './templates.js';
import { lspInterface, registerLspProvider } from './lsp.js';

/* ==========================================================================
   Built-in plugin registry (each entry is real JavaScript that runs through the public API)
   ========================================================================== */

function buildSnippetsCode() {
  const data = JSON.stringify(UI_SNIPPETS.map((s) => ({ id: s.id, name: s.name, icon: s.icon, html: s.html })));
  return [
    "WebNeo.plugin({",
    "  id: 'ui-snippets',",
    "  name: 'UI 片段库',",
    "  version: '1.2.0',",
    "  author: 'WebNeo',",
    "  icon: 'widgets',",
    "  description: '一键插入 Hero 首屏、导航栏、特性卡片、价格表、表单、页脚等常用网页片段。',",
    "  activate: function (ctx) {",
    "    var SNIPPETS = " + data + ";",
    "    function openPicker() {",
    "      var html = '<div class=\"opt-list\">' + SNIPPETS.map(function (s, i) {",
    "        return '<button class=\"opt-row\" data-i=\"' + i + '\"><span class=\"opt-ic\">' + ctx.ui.icon(s.icon) + '</span>' +",
    "          '<span class=\"opt-text\"><span class=\"opt-name\">' + s.name + '</span></span>' +",
    "          '<span class=\"action-trailing\">插入</span></button>';",
    "      }).join('') + '</div>';",
    "      ctx.ui.showPanel({",
    "        title: '插入 UI 片段',",
    "        subtitle: '片段会插入到当前 HTML 文件（优先放在 </body> 之前），可随时撤销。',",
    "        content: html,",
    "        onMount: function (root, panel) {",
    "          root.querySelectorAll('[data-i]').forEach(function (btn) {",
    "            btn.addEventListener('click', function () {",
    "              var s = SNIPPETS[Number(btn.getAttribute('data-i'))];",
    "              ctx.editor.insertHtml(s.html, { at: 'smart' });",
    "              ctx.ui.toast('已插入「' + s.name + '」', { type: 'success' });",
    "              panel.close();",
    "            });",
    "          });",
    "        }",
    "      });",
    "    }",
    "    ctx.commands.register({ id: 'insert', title: '插入 UI 片段…', icon: 'widgets', run: openPicker });",
    "    ctx.toolbar.add({ id: 'insert', icon: 'widgets', title: '插入 UI 片段', label: '片段', run: openPicker });",
    "  }",
    "});",
  ].join('\n');
}

const PLUGIN_DARK_PREVIEW = [
  "WebNeo.plugin({",
  "  id: 'preview-dark',",
  "  name: '暗色预览',",
  "  version: '1.0.0',",
  "  author: 'WebNeo',",
  "  icon: 'dark_mode',",
  "  description: '为浅色网页提供仅作用于预览的暗色滤镜，不改动任何源码；演示 preview.transform 钩子。',",
  "  activate: function (ctx) {",
  "    function isOn() { return ctx.storage.get('on', false); }",
  "    function toggle() {",
  "      var next = !isOn();",
  "      ctx.storage.set('on', next);",
  "      ctx.ui.toast(next ? '暗色预览已开启（仅影响预览，不修改源码）' : '暗色预览已关闭');",
  "      ctx.refreshPreview();",
  "    }",
  "    ctx.commands.register({ id: 'toggle', title: '切换预览暗色滤镜', icon: 'dark_mode', run: toggle });",
  "    ctx.toolbar.add({ id: 'toggle', icon: 'dark_mode', title: '预览暗色滤镜', run: toggle });",
  "    ctx.preview.transform(function (html) {",
  "      if (!isOn()) return html;",
  "      var css = '<style data-webneo-plugin=\"preview-dark\">html{filter:invert(1) hue-rotate(180deg);background:#111}html img,html video,html picture,html canvas,html iframe,html svg{filter:invert(1) hue-rotate(180deg)}</style>';",
  "      if (html.indexOf('</head>') >= 0) return html.replace('</head>', css + '</head>');",
  "      return css + html;",
  "    });",
  "  }",
  "});",
].join('\n');

const PLUGIN_SEO = [
  "WebNeo.plugin({",
  "  id: 'seo-check',",
  "  name: 'SEO 体检',",
  "  version: '1.1.0',",
  "  author: 'WebNeo',",
  "  icon: 'science',",
  "  description: '检查入口页面的标题、描述、语义标签、图片替代文本与移动端适配，生成评分报告。',",
  "  activate: function (ctx) {",
  "    function run() {",
  "      var html = ctx.project.read(ctx.project.entry) || '';",
  "      var doc = new DOMParser().parseFromString(html, 'text/html');",
  "      var checks = [];",
  "      function add(ok, title, tip) { checks.push({ ok: !!ok, title: title, tip: tip }); }",
  "      function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }",
  "      var titleEl = doc.querySelector('title');",
  "      var title = titleEl ? titleEl.textContent.trim() : '';",
  "      add(title.length >= 10 && title.length <= 60, '页面标题 <title>', title ? ('当前「' + title + '」(' + title.length + ' 字)' + (title.length < 10 ? '，偏短，建议 10–60 字' : title.length > 60 ? '，偏长，建议 10–60 字' : '，长度合适')) : '缺少 <title> 标签，搜索结果的标题将不可控');",
  "      var descEl = doc.querySelector('meta[name=\"description\"]');",
  "      var desc = descEl ? (descEl.getAttribute('content') || '').trim() : '';",
  "      add(desc.length >= 40 && desc.length <= 160, '页面描述 description', desc ? ('当前 ' + desc.length + ' 字' + (desc.length < 40 ? '，偏短，建议 40–160 字' : desc.length > 160 ? '，偏长，建议 40–160 字' : '，长度合适')) : '缺少 <meta name=\"description\">，建议补充 40–160 字的页面摘要');",
  "      var vp = doc.querySelector('meta[name=\"viewport\"]');",
  "      add(!!vp, '移动端 viewport', vp ? '已声明 viewport：' + vp.getAttribute('content') : '缺少 viewport，页面在手机上会被缩小显示');",
  "      var h1s = doc.querySelectorAll('h1');",
  "      add(h1s.length === 1, '唯一的一级标题 <h1>', h1s.length === 1 ? '页面有且仅有 1 个 <h1>：' + h1s[0].textContent.trim().slice(0, 30) : '当前有 ' + h1s.length + ' 个 <h1>，建议只保留 1 个核心标题');",
  "      var imgs = doc.querySelectorAll('img');",
  "      var missingAlt = 0;",
  "      imgs.forEach(function (img) { if (!img.getAttribute('alt')) missingAlt++; });",
  "      add(missingAlt === 0, '图片 alt 文本', imgs.length === 0 ? '页面没有 <img>，无需检查' : (missingAlt === 0 ? '全部 ' + imgs.length + ' 张图片都填写了 alt' : '有 ' + missingAlt + ' / ' + imgs.length + ' 张图片缺少 alt'));",
  "      var lang = doc.documentElement.getAttribute('lang');",
  "      add(!!lang, '语言声明 lang', lang ? '已声明 lang=\"' + lang + '\"' : '建议在 <html> 上添加 lang=\"zh-CN\"');",
  "      var og = doc.querySelector('meta[property=\"og:title\"]');",
  "      add(!!og, '社交分享 og:title', og ? '已配置 Open Graph 标题' : '未配置 og:title，分享到社交平台时卡片信息可能不完整');",
  "      var good = checks.filter(function (c) { return c.ok; }).length;",
  "      var score = Math.round((good / checks.length) * 100);",
  "      var color = score >= 80 ? '#10b981' : score >= 55 ? '#f59e0b' : '#ef4444';",
  "      var body = '<div class=\"seo-summary\"><div class=\"seo-score\" style=\"--p:' + score + ';--c:' + color + '\"><div class=\"seo-score-in\"><strong>' + score + '</strong><span>分</span></div></div>' +",
  "        '<div><div class=\"seo-grade\">' + (score >= 80 ? '表现优秀' : score >= 55 ? '还有优化空间' : '需要重点改进') + '</div><div class=\"seo-sub\">通过 ' + good + ' / ' + checks.length + ' 项检查 · ' + ctx.project.entry + '</div></div></div>' +",
  "        '<div class=\"chk-list\">' + checks.map(function (c) {",
  "          return '<div class=\"chk-row\"><span class=\"chk-ic ' + (c.ok ? 'ok' : 'bad') + '\">' + ctx.ui.icon(c.ok ? 'check' : 'close') + '</span><div><div class=\"chk-title\">' + esc(c.title) + '</div><div class=\"chk-tip\">' + esc(c.tip) + '</div></div></div>';",
  "        }).join('') + '</div>';",
  "      ctx.ui.showPanel({ title: 'SEO 体检报告', subtitle: '静态检查，仅供优化参考', content: body });",
  "    }",
  "    ctx.commands.register({ id: 'run', title: '运行 SEO 体检', icon: 'science', run: run });",
  "    ctx.toolbar.add({ id: 'run', icon: 'science', title: '运行 SEO 体检', label: 'SEO', run: run });",
  "  }",
  "});",
].join('\n');

const PLUGIN_PALETTE = [
  "WebNeo.plugin({",
  "  id: 'palette-extractor',",
  "  name: '配色提取器',",
  "  version: '1.0.0',",
  "  author: 'WebNeo',",
  "  icon: 'palette',",
  "  description: '扫描项目里所有 HTML / CSS / JS 文件使用到的颜色，生成色板并按出现次数排序。',",
  "  activate: function (ctx) {",
  "    function run() {",
  "      var counts = {};",
  "      ctx.project.list().forEach(function (path) {",
  "        if (!/\\.(html?|css|js|mjs|svg)$/i.test(path)) return;",
  "        var text = ctx.project.read(path) || '';",
  "        var re = /#[0-9a-fA-F]{6}\\b|#[0-9a-fA-F]{3}\\b|rgba?\\([^)]+\\)/g;",
  "        var m;",
  "        while ((m = re.exec(text))) {",
  "          var c = m[0].toLowerCase();",
  "          if (/^rgba\\(/.test(c) && /,\\s*0(\\.0+)?\\)$/.test(c)) continue;",
  "          counts[c] = (counts[c] || 0) + 1;",
  "        }",
  "      });",
  "      var list = Object.keys(counts).map(function (c) { return { color: c, n: counts[c] }; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 36);",
  "      if (!list.length) { ctx.ui.toast('项目里暂时没有找到颜色值'); return; }",
  "      var body = '<p class=\"docs-p\">共找到 ' + Object.keys(counts).length + ' 种颜色，点击色块即可复制色值。</p>' +",
  "        '<div class=\"pal-grid\">' + list.map(function (it) {",
  "          return '<button class=\"pal-item\" data-color=\"' + it.color + '\"><span class=\"pal-chip\" style=\"background:' + it.color + '\"></span><span class=\"pal-hex\">' + it.color + '</span><span class=\"pal-count\">×' + it.n + '</span></button>';",
  "        }).join('') + '</div>';",
  "      ctx.ui.showPanel({ title: '页面配色提取', subtitle: '按使用次数排序', content: body, onMount: function (root) {",
  "        root.querySelectorAll('.pal-item').forEach(function (btn) {",
  "          btn.addEventListener('click', function () {",
  "            var c = btn.getAttribute('data-color');",
  "            ctx.ui.copy(c).then(function () { ctx.ui.toast('已复制 ' + c, { type: 'success' }); });",
  "          });",
  "        });",
  "      } });",
  "    }",
  "    ctx.commands.register({ id: 'run', title: '提取页面配色', icon: 'palette', run: run });",
  "    ctx.toolbar.add({ id: 'run', icon: 'palette', title: '提取页面配色', label: '配色', run: run });",
  "  }",
  "});",
].join('\n');

const PLUGIN_LSP_DEMO = String.raw`WebNeo.plugin({
  id: 'lsp-extras',
  name: 'LSP 扩展示例',
  version: '1.0.0',
  author: 'WebNeo',
  icon: 'rule_folder',
  description: '演示 ctx.lsp.interface：CSS 变量悬停、图片 alt 检查、console.log 提醒，全部由插件 provider 提供。',
  activate: function (ctx) {
    var api = ctx.lsp.interface;

    // 1) CSS 悬停：悬停在 --变量 上，显示它在当前文件里的定义值
    api.registerProvider('css', {
      id: 'css-var-hover',
      provideHover: function (e) {
        var lines = e.content.split('\n');
        var line = lines[e.line - 1] || '';
        var re = /--[a-z0-9-]+/gi;
        var m;
        var hit = null;
        while ((m = re.exec(line))) {
          if (e.column - 1 >= m.index && e.column - 1 <= m.index + m[0].length) hit = m[0];
        }
        if (!hit) return null;
        var def = null;
        var lines2 = e.content.split('\n');
        for (var i = 0; i < lines2.length; i++) {
          var idx = lines2[i].indexOf(hit);
          if (idx < 0) continue;
          var after = lines2[i].slice(idx + hit.length);
          var mm = after.match(/^\s*:\s*([^;}\n]+)/);
          if (mm) { def = mm[1].trim(); break; }
        }
        return '**' + hit + '** · ' + (def ? ('当前文件里定义为 ' + def) : '当前文件里没有找到定义') + ' · 来自「LSP 扩展示例」插件的悬停';
      }
    });

    // 2) HTML 诊断：<img> 缺 alt、target="_blank" 缺 rel
    api.registerProvider('html', {
      id: 'a11y-lite',
      provideDiagnostics: function (e) {
        var out = [];
        var lines = e.content.split('\n');
        for (var i = 0; i < lines.length; i++) {
          var ln = lines[i];
          var img = ln.match(/<img\b[^>]*>/i);
          if (img && !/\balt\s*=/i.test(img[0])) out.push({ line: i + 1, column: ln.indexOf('<img') + 1, severity: 'warning', message: 'LSP 扩展示例：<img> 缺少 alt 属性', code: 'a11y/img-alt' });
          if (/<a\b[^>]*target=["']_blank["']/i.test(ln) && !/rel\s*=/i.test(ln)) out.push({ line: i + 1, column: ln.indexOf('<a') + 1, severity: 'warning', message: 'LSP 扩展示例：target="_blank" 建议加 rel="noopener"', code: 'a11y/rel-noopener' });
        }
        return out;
      }
    });

    // 3) JS 诊断 + 悬停：console.log 提醒；悬停在 console 上给出说明
    api.registerProvider('javascript', {
      id: 'js-hygiene',
      provideDiagnostics: function (e) {
        var out = [];
        var lines = e.content.split('\n');
        for (var i = 0; i < lines.length; i++) {
          var at = lines[i].indexOf('console.log');
          if (at >= 0) out.push({ line: i + 1, column: at + 1, endLine: i + 1, endColumn: at + 12, severity: 'warning', message: 'LSP 扩展示例：发布前记得移除 console.log', code: 'no-console' });
        }
        return out;
      },
      provideHover: function (e) {
        if (e.word === 'console') return '**console** · 来自「LSP 扩展示例」插件的悬停提示 · 发布前可清理调试输出';
        return null;
      }
    });

    ctx.commands.register({
      id: 'status', title: '查看语言服务状态', icon: 'rule_folder',
      run: function () {
        var s = api.status();
        ctx.ui.toast('语言服务：' + (s.active.join(' / ') || '未启动') + ' · 问题 ' + (s.errors + s.warnings) + ' 条 · provider ' + s.providers + ' 个');
      }
    });
  }
});`;

export const BUILTIN_PLUGINS = [
  { id: 'ui-snippets', name: 'UI 片段库', icon: 'widgets', description: '一键插入 Hero、导航栏、卡片、价格表、表单、页脚等常用片段。', code: buildSnippetsCode() },
  { id: 'preview-dark', name: '暗色预览', icon: 'dark_mode', description: '仅作用于预览的暗色滤镜，演示 preview.transform 钩子。', code: PLUGIN_DARK_PREVIEW },
  { id: 'seo-check', name: 'SEO 体检', icon: 'science', description: '检查标题、描述、语义标签与图片 alt，生成 SEO 评分报告。', code: PLUGIN_SEO },
  { id: 'palette-extractor', name: '配色提取器', icon: 'palette', description: '扫描项目内所有文件，提取页面配色并一键复制色值。', code: PLUGIN_PALETTE },
  { id: 'lsp-extras', name: 'LSP 扩展示例', icon: 'rule_folder', description: '演示 ctx.lsp.interface：CSS 变量悬停、图片 alt 检查、console.log 提醒与自定义悬停。', code: PLUGIN_LSP_DEMO },
];

export const PLUGIN_TEMPLATE = `// WebNeo 插件模板 —— 保存为 my-plugin.js 后即可在「插件」页安装
WebNeo.plugin({
  id: 'hello-webneo',            // 唯一标识（小写字母、数字、连字符）
  name: '你好插件',               // 显示名称
  version: '1.0.0',
  author: '你的名字',
  icon: 'extension',             // Material Symbols 图标名
  description: '用一句话介绍这个插件能做什么。',

  // activate 在插件启用时调用；可返回一个清理函数，停用时会执行
  activate: function (ctx) {
    // 1) 注册命令（出现在「命令面板」中）
    ctx.commands.register({
      id: 'greet',
      title: '向当前项目问好',
      icon: 'bolt',
      run: function () {
        var html = ctx.editor.getValue();
        ctx.ui.toast('你好，WebNeo！当前文件 ' + ctx.editor.activeFile() + ' 共 ' + html.length + ' 个字符');
      }
    });

    // 2) 在代码工具栏添加按钮
    ctx.toolbar.add({ id: 'greet', icon: 'bolt', title: '问好', label: '问好', run: function () {
      ctx.commands.run('greet');
    } });

    // 3) 预览注入钩子：每次生成预览 HTML 时调用
    ctx.preview.transform(function (html, info) {
      return html.replace('</head>', '<!-- powered by hello-webneo --></head>');
    });

    // 4) 监听项目事件：save / preview / package / projectOpen
    ctx.hooks.on('save', function (e) {
      // e.project 为当前项目
    });

    // 5) LSP 对接：给语言服务挂自定义补全 / 悬停 / 诊断（HTML / CSS / JavaScript / TypeScript / JSON）
    ctx.lsp.interface.registerProvider('css', {
      id: 'my-rules',
      provideDiagnostics: function (info) {
        // info: { path, content, language }，返回 [{ line, column, severity: 'warning', message }]
        return [];
      }
    });

    // 6) 注册 AI 工具（Agent 模式下 AI 可以调用）
    ctx.ai.registerTool({
      name: 'count_lines',
      description: '统计当前项目某个文件的行数',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute: function (args) {
        var text = ctx.project.read(args.path) || '';
        return text.split('\\n').length + ' 行';
      }
    });
  }
});`;

/** 插件侧的 LSP 对接：ctx.lsp.interface（+ 平级别名） */
function makePluginLsp(pluginId, rt, app) {
  const handles = new Map();
  const keyOf = (lang, pid) => `${String(lang || '').toLowerCase()}@${pid}`;

  const formatPath = (path) => {
    try {
      if (!path) return Promise.resolve(app.formatActive?.() ?? false);
      const active = app.getActiveFile?.();
      if (path !== active) app.openFile?.(path);
      return Promise.resolve(app.formatActive?.() ?? false);
    } catch (e) { console.warn('[WebNeo LSP] format 出错', e); return Promise.resolve(false); }
  };

  const registerProvider = (language, def) => {
    const h = registerLspProvider(pluginId, language, def);
    handles.set(keyOf(h.language, h.id), h);
    rt.disposers.push(() => { handles.delete(keyOf(h.language, h.id)); h.dispose(); });
    return h;
  };

  const unregisterProvider = (language, providerId) => {
    const lang = String(language || '').toLowerCase();
    let removed = 0;
    for (const [k, h] of [...handles]) {
      if ((!lang || k.startsWith(lang + '@')) && (!providerId || h.id === providerId)) { h.dispose(); handles.delete(k); removed += 1; }
    }
    return removed;
  };

  const onProblems = (fn) => {
    const off = lspInterface.onProblems(fn);
    rt.disposers.push(off);
    return off;
  };

  const iface = {
    languages: () => lspInterface.languages(),
    activeModes: () => lspInterface.activeModes(),
    status: () => lspInterface.status(),
    capabilities: () => lspInterface.capabilities(),
    problems: (path) => lspInterface.problems(path),
    providers: (language) => lspInterface.providers(language).filter((p) => p.owner === pluginId),
    onProblems,
    ensure: (target) => lspInterface.ensure(target),
    format: formatPath,
    registerProvider,
    unregisterProvider,
  };

  return {
    interface: iface,
    // 平级别名：ctx.lsp.problems(...) === ctx.lsp.interface.problems(...)
    languages: iface.languages,
    activeModes: iface.activeModes,
    status: iface.status,
    capabilities: iface.capabilities,
    problems: iface.problems,
    onProblems: iface.onProblems,
    ensure: iface.ensure,
    format: iface.format,
    registerProvider: iface.registerProvider,
    unregisterProvider: iface.unregisterProvider,
  };
}

/* ==========================================================================
   PluginHost
   ========================================================================== */

export class PluginHost {
  /**
   * @param {object} app bridge provided by app.js
   *   getProject(), getActiveFile(), getEditorValue(), setEditorValue(v), editorInsertText(t),
   *   editorInsertHtml(html, opts), openFile(path), formatActive(), refreshPreview(),
   *   updateFile(path, content, opts), createFile(path, content, opts), deleteFile(path, opts),
   *   runAI(prompt, opts), getSettings(), toast, onChange()
   */
  constructor(app) {
    this.app = app;
    this.records = new Map();     // id -> { id, code, enabled, builtin, installedAt, meta, error }
    this.active = new Map();      // id -> runtime { meta, def, ctx, commands, toolbars, menus, hooks, transforms, aiTools, quickActions, disposers }
    this._coreCommands = [];
    this.initialized = false;
  }

  async init() {
    if (this.initialized) return;
    this.initialized = true;
    let list = await db.getAll('plugins');
    if (!list.length) {
      // First run: install the first three built-ins right away; the rest stay in the
      // gallery so the one-click install flow is discoverable.
      for (const b of BUILTIN_PLUGINS.slice(0, 3)) {
        list.push({ id: b.id, code: b.code, enabled: true, builtin: true, installedAt: Date.now() });
      }
      for (const rec of list) await db.put('plugins', rec);
    }
    for (const rec of list) {
      rec.meta = this._peekMeta(rec.code) || { id: rec.id, name: rec.id, version: '', author: '', description: '', icon: 'extension' };
      this.records.set(rec.id, rec);
    }
    for (const rec of this.records.values()) {
      if (rec.enabled) this._activate(rec);
    }
  }

  _peekMeta(code) {
    let def = null;
    try {
      const api = { plugin(d) { def = d; }, version: '1.0' };
      new Function('WebNeo', code)(api);
      if (!def || typeof def !== 'object') return null;
      return {
        id: String(def.id || '').trim(),
        name: String(def.name || def.id || '未命名插件'),
        version: String(def.version || '0.0.0'),
        author: String(def.author || '匿名'),
        description: String(def.description || ''),
        icon: String(def.icon || 'extension'),
      };
    } catch (e) {
      return null;
    }
  }

  _scopedStorage(id) {
    const prefix = `webneo.plugin.${id}.`;
    return {
      get(key, def) {
        try { const raw = localStorage.getItem(prefix + key); return raw === null ? def : JSON.parse(raw); } catch { return def; }
      },
      set(key, val) { try { localStorage.setItem(prefix + key, JSON.stringify(val)); } catch { /* */ } },
      remove(key) { try { localStorage.removeItem(prefix + key); } catch { /* */ } },
    };
  }

  _activate(rec) {
    if (this.active.has(rec.id)) return;
    const meta = rec.meta || this._peekMeta(rec.code) || { id: rec.id, name: rec.id, version: '0.0.0', author: '', description: '', icon: 'extension' };
    rec.meta = meta;
    rec.error = '';
    const rt = { meta, def: null, commands: [], toolbars: [], menus: [], hooks: {}, transforms: [], aiTools: [], quickActions: [], disposers: [], ctx: null };
    const id = rec.id;
    const host = this;
    const app = this.app;
    const prefixId = (cmdId) => `${id}.${cmdId || 'cmd'}`;

    const ctx = {
      plugin: meta,
      version: '1.0',
      commands: {
        register(def) {
          if (!def || typeof def.run !== 'function') throw new Error('command 需要提供 run() 函数');
          const cmd = { id: prefixId(def.id), title: String(def.title || def.id), icon: def.icon || 'bolt', run: def.run, source: id, sourceName: meta.name, pluginCommand: true };
          rt.commands.push(cmd);
          app.onCommandsChanged?.();
          rt.disposers.push(() => { rt.commands = rt.commands.filter((c) => c !== cmd); app.onCommandsChanged?.(); });
        },
        run(cmdId) { host.runCommand(prefixId(cmdId)); },
      },
      toolbar: {
        add(def) {
          if (!def || typeof def.run !== 'function') throw new Error('toolbar 需要提供 run() 函数');
          const item = { key: `${id}.${def.id || rt.toolbars.length}`, icon: def.icon || 'bolt', title: def.title || '', label: def.label || '', run: def.run, source: id };
          rt.toolbars.push(item);
          app.onCommandsChanged?.();
          rt.disposers.push(() => { rt.toolbars = rt.toolbars.filter((t) => t !== item); app.onCommandsChanged?.(); });
        },
      },
      menus: {
        add(def) { rt.menus.push(def); },
      },
      hooks: {
        on(event, fn) { if (typeof fn !== 'function') return; (rt.hooks[event] || (rt.hooks[event] = [])).push(fn); rt.disposers.push(() => { rt.hooks[event] = (rt.hooks[event] || []).filter((f) => f !== fn); }); },
      },
      preview: {
        transform(fn) { if (typeof fn === 'function') rt.transforms.push(fn); },
      },
      ai: {
        registerTool(def) {
          if (!def || !def.name || typeof def.execute !== 'function') throw new Error('AI 工具需要 name 与 execute');
          rt.aiTools.push({ name: `${id}__${def.name}`, displayName: def.name, description: def.description || '', parameters: def.parameters || { type: 'object', properties: {} }, execute: def.execute });
        },
        addQuick(action) { if (action && action.label) rt.quickActions.push(action); },
        ask(prompt, opts) { return app.runAI?.(prompt, opts) ?? Promise.resolve(''); },
        get configured() { return !!app.getSettings?.().ai?.apiKey; },
      },
      project: {
        get name() { return app.getProject()?.name || ''; },
        get entry() { return app.getProject()?.entry || 'index.html'; },
        get files() { return { ...(app.getProject()?.files || {}) }; },
        list() { return Object.keys(app.getProject()?.files || {}); },
        read(path) { return app.getProject()?.files?.[path]; },
        write(path, content) { app.updateFile(path, content, { fromPlugin: id }); return true; },
        create(path, content) { app.createFile(path, content ?? '', { fromPlugin: id, silent: true }); return true; },
        remove(path) { app.deleteFile(path, { fromPlugin: id, silent: true }); return true; },
      },
      editor: {
        activeFile() { return app.getActiveFile(); },
        getValue() { return app.getEditorValue(); },
        setValue(v) { app.setEditorValue(v); },
        insertText(t) { app.editorInsertText(String(t)); },
        insertHtml(html, opts) { return app.editorInsertHtml(String(html), opts || {}); },
        openFile(path) { app.openFile(path); },
        format() { return app.formatActive(); },
      },
      ui: {
        toast: (msg, opts) => toast(msg, opts),
        confirm: (opts) => confirmDialog(typeof opts === 'string' ? { title: '确认', message: opts } : opts),
        prompt: (opts) => import('./ui.js').then((m) => m.promptDialog(opts)),
        showPanel(opts) {
          const sh = openSheet({ title: opts.title || meta.name, subtitle: opts.subtitle || '', content: opts.content || '', onClose: opts.onClose });
          try { opts.onMount?.(sh.body, sh); } catch (e) { console.error('[WebNeo plugin] panel mount error', e); }
          return sh;
        },
        icon: (name, cls) => icon(name, cls || ''),
        copy: (text) => copyText(String(text)),
      },
      lsp: makePluginLsp(id, rt, app),
      storage: this._scopedStorage(id),
      refreshPreview: () => app.refreshPreview?.(),
      refreshPlugins: () => app.onPluginsChanged?.(),
      log: (...args) => console.log(`[plugin:${id}]`, ...args),
    };
    rt.ctx = ctx;

    try {
      let def = null;
      const api = { plugin(d) { def = d; }, version: '1.0' };
      new Function('WebNeo', rec.code)(api);
      if (!def) throw new Error('未调用 WebNeo.plugin({...})');
      if (typeof def.activate !== 'function') throw new Error('插件缺少 activate(ctx) 函数');
      rt.def = def;
      const ret = def.activate(ctx);
      if (typeof ret === 'function') rt.disposers.push(ret);
      if (ret && typeof ret.dispose === 'function') rt.disposers.push(() => ret.dispose());
      this.active.set(id, rt);
      rec.error = '';
    } catch (e) {
      console.error(`[WebNeo] plugin "${id}" failed to activate:`, e);
      rec.error = (e && e.message) || String(e);
      this._disposeRuntime(rt);
    }
    app.onCommandsChanged?.();
  }

  _disposeRuntime(rt) {
    for (const d of rt.disposers.reverse()) { try { d(); } catch (e) { console.warn(e); } }
    rt.disposers = [];
    rt.commands = []; rt.toolbars = []; rt.transforms = [];
  }

  _deactivate(id) {
    const rt = this.active.get(id);
    if (!rt) return;
    this._disposeRuntime(rt);
    this.active.delete(id);
    this.app.onCommandsChanged?.();
  }

  async setEnabled(id, enabled) {
    const rec = this.records.get(id);
    if (!rec) return;
    rec.enabled = !!enabled;
    await db.put('plugins', rec);
    rec.error = '';
    if (enabled) this._activate(rec); else this._deactivate(id);
    this.app.onPluginsChanged?.();
  }

  async uninstall(id) {
    this._deactivate(id);
    this.records.delete(id);
    await db.delete('plugins', id);
    this.app.onPluginsChanged?.();
    this.app.onCommandsChanged?.();
  }

  async installBuiltin(id) {
    const b = BUILTIN_PLUGINS.find((x) => x.id === id);
    if (!b) return;
    const rec = { id: b.id, code: b.code, enabled: true, builtin: true, installedAt: Date.now() };
    rec.meta = this._peekMeta(rec.code);
    await db.put('plugins', rec);
    this.records.set(rec.id, rec);
    this._activate(rec);
    this.app.onPluginsChanged?.();
    if (rec.error) toast(`插件启用失败：${rec.error}`, { type: 'error' });
    else toast(`已安装并启用「${rec.meta.name}」`, { type: 'success' });
  }

  /** Install (or update) a plugin from raw JavaScript source. Returns { ok, id, error }. */
  async installFromCode(code, { silent = false } = {}) {
    const meta = this._peekMeta(code);
    if (!meta) return { ok: false, error: '无法解析插件：请确认代码调用了 WebNeo.plugin({...}) 且语法正确' };
    if (!meta.id || !/^[a-z0-9][a-z0-9-_]*$/i.test(meta.id)) return { ok: false, error: '插件缺少合法的 id（仅支持字母、数字、- 和 _）' };
    if (!/^\s*activate\s*[:(]/.test(code) && !/activate\s*(:|\()/m.test(code)) return { ok: false, error: '插件缺少 activate(ctx) 函数' };
    const id = meta.id;
    const existing = this.records.get(id);
    if (existing) this._deactivate(id);
    const rec = { id, code, enabled: true, builtin: existing?.builtin || false, installedAt: existing?.installedAt || Date.now() };
    rec.meta = meta;
    await db.put('plugins', rec);
    this.records.set(id, rec);
    this._activate(rec);
    this.app.onPluginsChanged?.();
    if (!silent) {
      if (rec.error) toast(`已安装，但启用失败：${rec.error}`, { type: 'error' });
      else toast(`插件「${meta.name}」已安装并启用`, { type: 'success' });
    }
    return { ok: !rec.error, id, error: rec.error || '' };
  }

  /* ---------------- aggregated capabilities ---------------- */

  getCommands() {
    const out = [];
    for (const rt of this.active.values()) {
      for (const c of rt.commands) out.push({ ...c, run: () => { try { c.run(); } catch (e) { toast(`插件命令出错：${e.message}`, { type: 'error' }); } } });
    }
    return out;
  }

  runCommand(fullId) {
    const c = this.getCommands().find((x) => x.id === fullId);
    if (c) { c.run(); return true; }
    return false;
  }

  getToolbars() {
    const out = [];
    for (const rt of this.active.values()) for (const t of rt.toolbars) out.push(t);
    return out;
  }

  getAiTools() {
    const out = [];
    for (const rt of this.active.values()) for (const t of rt.aiTools) out.push(t);
    return out;
  }

  getAiQuickActions() {
    const out = [];
    for (const rt of this.active.values()) for (const q of rt.quickActions) out.push(q);
    return out;
  }

  getTransforms() {
    const out = [];
    for (const rt of this.active.values()) for (const f of rt.transforms) out.push(f);
    return out;
  }

  dispatchHooks(event, payload) {
    for (const rt of this.active.values()) {
      const fns = rt.hooks[event];
      if (!fns) continue;
      for (const fn of fns) {
        try { fn(payload); } catch (e) { console.warn(`[WebNeo] plugin hook "${event}" error:`, e); }
      }
    }
  }

  listInstalled() {
    return [...this.records.values()].map((rec) => {
      const rt = this.active.get(rec.id);
      return {
        ...rec,
        meta: rec.meta || { id: rec.id, name: rec.id, icon: 'extension', description: '', version: '', author: '' },
        error: rec.error || '',
        active: !!rt,
        commandCount: rt ? rt.commands.length : 0,
        toolbarCount: rt ? rt.toolbars.length : 0,
        transformCount: rt ? rt.transforms.length : 0,
        aiToolCount: rt ? rt.aiTools.length : 0,
      };
    }).sort((a, b) => (b.installedAt || 0) - (a.installedAt || 0));
  }
}

/* ==========================================================================
   Plugin manager UI
   ========================================================================== */

export function renderPluginsUI(host, els, rerender) {
  const installed = host.listInstalled();
  const installedIds = new Set(installed.map((p) => p.id));
  const gallery = BUILTIN_PLUGINS.filter((b) => !installedIds.has(b.id));

  els.pluginCount.textContent = `${installed.length} 个 · ${installed.filter((p) => p.enabled && !p.error).length} 个已启用`;
  els.galleryCount.textContent = gallery.length ? `${gallery.length} 个可安装` : '全部已安装';

  els.installedPlugins.innerHTML = installed.length ? installed.map((p) => {
    const m = p.meta;
    const disabled = !p.enabled;
    const cmds = [];
    if (p.commandCount) cmds.push(`${p.commandCount} 个命令`);
    if (p.toolbarCount) cmds.push(`${p.toolbarCount} 个工具按钮`);
    if (p.transformCount) cmds.push(`${p.transformCount} 个预览钩子`);
    if (p.aiToolCount) cmds.push(`${p.aiToolCount} 个 AI 工具`);
    return `<article class="plugin-card ${disabled ? 'disabled' : ''} ${p.error ? 'error' : ''}" data-plugin="${esc(p.id)}">
      <div class="pg-top">
        <span class="pg-icon">${icon(m.icon || 'extension')}</span>
        <div class="pg-info">
          <div class="pg-name">${esc(m.name || p.id)}<span class="pg-ver">v${esc(m.version || '0.0.0')}</span>${p.builtin ? '<span class="pg-builtin">内置</span>' : ''}</div>
          <div class="pg-desc">${esc(m.description || '')}</div>
          <div class="pg-author">by ${esc(m.author || '匿名')}${cmds.length ? ' · ' + cmds.join(' · ') : ''}</div>
        </div>
        <div class="pg-toggle"><md-switch aria-label="启用 ${esc(m.name)}" ${p.enabled ? 'selected' : ''} data-toggle="${esc(p.id)}"></md-switch></div>
      </div>
      ${p.error ? `<div class="pg-err">${icon('error')}<span>启用失败：${esc(p.error)}</span></div>` : ''}
      <div class="pg-bottom">
        <button class="btn btn-text btn-sm" data-src="${esc(p.id)}">${icon('code')}查看源码</button>
        <span class="flex-spacer"></span>
        <button class="btn btn-text btn-sm" data-uninstall="${esc(p.id)}">${icon('delete')}卸载</button>
      </div>
    </article>`;
  }).join('') : `<div class="empty-state"><div class="empty-ic">${icon('extension')}</div><p class="empty-title">还没有安装插件</p><p class="empty-sub">从下方示例安装，或编写自己的 JavaScript 插件。</p></div>`;

  els.galleryPlugins.innerHTML = gallery.length ? gallery.map((b) => {
    const m = host._peekMeta(b.code) || { name: b.name, version: '1.0.0', author: 'WebNeo', description: b.description, icon: b.icon };
    return `<article class="plugin-card" data-gallery="${esc(b.id)}">
      <div class="pg-top">
        <span class="pg-icon">${icon(m.icon || b.icon)}</span>
        <div class="pg-info">
          <div class="pg-name">${esc(m.name || b.name)}<span class="pg-ver">v${esc(m.version)}</span></div>
          <div class="pg-desc">${esc(m.description || b.description)}</div>
          <div class="pg-author">by ${esc(m.author)}</div>
        </div>
        <button class="btn btn-tonal btn-sm" data-install="${esc(b.id)}">${icon('add')}安装</button>
      </div>
    </article>`;
  }).join('') : '';

  // Bind events
  els.installedPlugins.querySelectorAll('md-switch[data-toggle]').forEach((sw) => {
    sw.addEventListener('change', async () => {
      const id = sw.dataset.toggle;
      await host.setEnabled(id, sw.selected);
      const rec = host.records.get(id);
      if (sw.selected && rec?.error) toast(`启用失败：${rec.error}`, { type: 'error' });
      else toast(sw.selected ? '插件已启用' : '插件已停用');
      rerender();
    });
  });
  els.installedPlugins.querySelectorAll('[data-src]').forEach((b) => b.addEventListener('click', () => openPluginSource(host.records.get(b.dataset.src))));
  els.installedPlugins.querySelectorAll('[data-uninstall]').forEach((b) => b.addEventListener('click', async () => {
    const rec = host.records.get(b.dataset.uninstall);
    const name = rec?.meta?.name || b.dataset.uninstall;
    const ok = await confirmDialog({ title: `卸载「${name}」？`, message: '插件提供的命令、工具栏按钮与钩子会同时移除。你之后仍可以从示例插件中重新安装。', confirmText: '卸载', danger: true });
    if (!ok) return;
    await host.uninstall(b.dataset.uninstall);
    toast(`已卸载「${name}」`);
    rerender();
  }));
  els.galleryPlugins.querySelectorAll('[data-install]').forEach((b) => b.addEventListener('click', async () => {
    await host.installBuiltin(b.dataset.install);
    rerender();
  }));
}

export function openPluginSource(rec) {
  if (!rec) return;
  const m = rec.meta || {};
  openSheet({
    title: `${m.name || rec.id} · 源码`,
    subtitle: `v${m.version || '1.0.0'} · ${rec.builtin ? '内置插件' : '本地插件'} · 使用 WebNeo 插件 API`,
    content: `<pre class="docs-pre">${highlightCode(rec.code, 'js')}</pre>`,
    actions: [
      { label: '下载 .js', icon: 'download', onClick: () => { download(`${rec.id}.js`, rec.code, 'text/javascript'); toast('已下载插件文件', { type: 'success' }); } },
      { label: '复制源码', icon: 'content_copy', variant: 'tonal', onClick: async () => { await copyText(rec.code); toast('源码已复制', { type: 'success' }); } },
    ],
  });
}

export function openPluginDocs() {
  const apiRows = [
    ['ctx.commands.register({ id, title, icon, run })', '注册命令，出现在命令面板；插件内可用 ctx.commands.run(id) 调用'],
    ['ctx.toolbar.add({ id, icon, title, label, run })', '在代码编辑器工具栏添加按钮'],
    ['ctx.preview.transform(fn)', '每次生成预览 HTML 时调用：fn(html, { project, mode }) 返回新的 HTML'],
    ['ctx.hooks.on(event, fn)', '监听事件：save / preview / package / visualCommit / projectOpen / lspProblems'],
    ['ctx.ai.registerTool({ name, description, parameters, execute })', '注册供 AI Agent 调用的工具（JSON Schema 参数）'],
    ['ctx.ai.addQuick({ label, prompt })', '在 AI 面板添加快捷指令'],
    ['ctx.ai.ask(prompt)', '直接向当前配置的 AI 服务提问，返回 Promise<string>'],
    ['ctx.project.list() / read(path) / write(path, content)', '读取与写入当前项目文件（写入会自动保存并刷新预览）'],
    ['ctx.project.create(path, content) / remove(path)', '新建或删除项目文件'],
    ['ctx.editor.activeFile() / getValue() / setValue(v)', '读写当前打开文件的 Monaco 内容'],
    ['ctx.editor.insertText(t) / insertHtml(html, { at })', '在光标处插入文本；insertHtml 的 at 可为 "smart"（HTML 文件插到 </body> 前）'],
    ['ctx.ui.toast(msg) / confirm(opts) / showPanel({ title, content, onMount })', '提示、确认对话框与自定义底部面板'],
    ['ctx.storage.get(key, def) / set(key, val)', '插件隔离的持久化存储（localStorage）'],
    ['ctx.lsp.interface.status() / problems(path?)', 'LSP 对接（读）：状态、问题列表、onProblems 订阅、ensure(lang|path) 启动服务、format(path?) 格式化'],
    ['ctx.lsp.interface.registerProvider(lang, { provideCompletionItems, provideHover, provideDiagnostics })', 'LSP 对接（写）：给 HTML / CSS / JavaScript / TypeScript / JSON 挂插件 provider，与内置语言服务并行'],
    ['ctx.refreshPreview()', '手动刷新所有预览窗口'],
  ];
  const content = `
    <p class="docs-p">插件就是一个普通的 JavaScript 文件：调用 <code class="inline-code">WebNeo.plugin({...})</code> 声明元信息，并在 <code class="inline-code">activate(ctx)</code> 中通过 <code class="inline-code">ctx</code> 使用 WebNeo 的能力。插件停用时自动清理所有注册项。</p>
    <h3 class="docs-h">ctx API 速查</h3>
    <table class="docs-table">${apiRows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
    <h3 class="docs-h">完整模板</h3>
    <pre class="docs-pre">${highlightCode(PLUGIN_TEMPLATE, 'js')}</pre>`;
  openSheet({
    title: '插件开发文档',
    subtitle: '几行 JavaScript，就能给 WebNeo 加上新能力',
    content,
    actions: [
      { label: '下载模板 .js', icon: 'download', onClick: () => { download('my-webneo-plugin.js', PLUGIN_TEMPLATE, 'text/javascript'); toast('已下载插件模板', { type: 'success' }); } },
      { label: '复制模板', icon: 'content_copy', variant: 'tonal', onClick: async () => { await copyText(PLUGIN_TEMPLATE); toast('模板已复制', { type: 'success' }); } },
    ],
  });
}

export function openPluginEditor(host, onInstalled) {
  const defaultCode = PLUGIN_TEMPLATE.replace("id: 'hello-webneo'", "id: 'my-plugin'").replace("name: '你好插件'", "name: '我的插件'");
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <p class="docs-p" style="margin-bottom:10px">粘贴或编写插件代码，点击「安装并启用」。如果 <code class="inline-code">id</code> 已存在则会覆盖更新。</p>
    <textarea class="inp plugin-editor-area" id="pluginCodeInput" spellcheck="false" autocapitalize="off" autocomplete="off">${esc(defaultCode)}</textarea>`;
  const sh = openSheet({
    title: '编写插件',
    subtitle: 'JavaScript · 使用 WebNeo 插件 API',
    content: wrap,
    actions: [
      { label: '安装并启用', icon: 'extension', variant: 'filled', keepOpen: true, onClick: async () => {
        const code = wrap.querySelector('#pluginCodeInput').value;
        if (!code.trim()) { toast('请先输入插件代码', { type: 'error' }); return false; }
        const res = await host.installFromCode(code);
        if (res.ok) { sh.close(); onInstalled?.(); }
        else toast(res.error || '安装失败', { type: 'error' });
        return false;
      } },
    ],
  });
  sh.el.querySelector('.sheet-actions').prepend(Object.assign(document.createElement('span'), { className: 'flex-spacer' }));
  // put hint text on the left of the action bar
  const hint = document.createElement('span');
  hint.className = 'sheet-action-hint';
  hint.textContent = '需要 API 说明？查看「开发文档」';
  sh.el.querySelector('.sheet-actions').prepend(hint);
}