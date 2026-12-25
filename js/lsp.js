// WebNeo · 浏览器内 LSP 层（HTML / CSS / JS·TS / JSON）
//
// 直接复用 vendor/monaco 里自带的 VS Code 语言服务，一个字节都不联网：
//   vs/language/html/htmlMode        → vscode-html-languageservice（补全标签/属性、悬停、格式化、内嵌 CSS·JS 诊断）
//   vs/language/css/cssMode          → vscode-css-languageservice（补全属性/取值、悬停、格式化、语法诊断）
//   vs/language/typescript/tsMode    → TypeScript 语言服务（JS 语义补全、悬停、签名、语义诊断、格式化）
//   vs/language/json/jsonMode        → vscode-json-languageservice（顺手带上，webmanifest 也受益）
//
// 每种语言按需懒加载：只有真的打开对应文件才会拉起对应 worker，手机端首屏不受影响。

import { fileLang } from './ui.js';

const MODULE_OF_MODE = {
  html: 'vs/language/html/htmlMode',
  css: 'vs/language/css/cssMode',
  ts: 'vs/language/typescript/tsMode',
  json: 'vs/language/json/jsonMode',
};

const MODE_OF_LANG = {
  html: 'html',
  css: 'css',
  javascript: 'ts',
  typescript: 'ts',
  json: 'json',
};

const LANG_OF_MODE = {
  html: ['html'],
  css: ['css'],
  ts: ['javascript', 'typescript'],
  json: ['json'],
};

// 常见的「宽 Element」写法补丁：<script> 里 document.querySelector('#x').style / .value
// 在 TS 的严格 DOM 类型里会报 2339，这里在 Element 上补几条最常见属性，
// 真正的拼写错误（style.colr 之类）仍然会报。
const WEB_AUGMENT_DTS = `
interface Element {
  style: CSSStyleDeclaration;
  dataset: DOMStringMap;
  innerHTML: string;
  outerHTML: string;
  innerText: string;
  value: any;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
  files: FileList | null;
}
interface EventTarget {
  value: any;
  checked: boolean;
}
`;

const state = {
  monaco: null,
  ready: false,
  onChange: null,
  loading: new Map(),
  configured: new Set(),
  active: new Set(), // 已激活的 mode
  getProject: null,  // () => Project，供接口查询问题
  listeners: new Set(), // onProblems 订阅者
  models: new WeakSet(), // 已挂上内容监听（插件诊断用）的模型
};

function requireAMD(modules) {
  return new Promise((resolve, reject) => {
    const req = window.require;
    if (typeof req !== 'function') { reject(new Error('AMD loader 未就绪')); return; }
    try {
      req(modules, (...mods) => resolve(mods), (err) => reject(err || new Error('模块加载失败')));
    } catch (e) { reject(e); }
  });
}

/** 接上 Monaco：注册标记变化回调，之后 ensureLspFor() 才会真正拉 worker。 */
export function attachLsp(monaco, { onChange, getProject } = {}) {
  if (!monaco) return false;
  state.monaco = monaco;
  if (typeof onChange === 'function') state.onChange = onChange;
  if (typeof getProject === 'function') state.getProject = getProject;
  if (!state.ready) {
    try {
      monaco.editor.onDidChangeMarkers(() => {
        state.onChange?.();
        emitProblems();
      });
    } catch (e) { console.warn('[WebNeo LSP] 订阅诊断失败', e); }
    state.ready = true;
  }
  // 给每个模型挂上内容监听，并给已登记的插件 provider 接上 Monaco
  try {
    for (const model of monaco.editor.getModels()) watchModel(model);
    monaco.editor.onDidCreateModel((model) => watchModel(model));
  } catch (e) { console.warn('[WebNeo LSP] 模型监听失败', e); }
  for (const prov of providers) wireProvider(prov);
  for (const model of safeModels()) {
    if (needsPluginDiagnostics(model)) schedulePluginDiagnostics(model);
  }
  return true;
}

function safeModels() {
  try { return state.monaco?.editor.getModels?.() || []; } catch { return []; }
}

function emitProblems() {
  if (!state.listeners.size) return;
  const project = state.getProject?.();
  const snapshot = project ? problemsFor(project) : { items: [], errors: 0, warnings: 0, byPath: {} };
  for (const fn of [...state.listeners]) {
    try { fn(snapshot); } catch (e) { console.warn('[WebNeo LSP] onProblems 回调出错', e); }
  }
}

/** 当前 Monaco 是否已接上（用于 UI 提示） */
export function lspReady() {
  return !!(state.monaco && state.ready);
}

/** 已激活的语言（html / css / ts / json 的 mode 名） */
export function lspActiveModes() {
  return [...state.active];
}

function configureMode(mode) {
  const m = state.monaco;
  if (!m || state.configured.has(mode)) return;
  const L = m.languages || {};
  try {
    if (mode === 'ts' && L.typescript) {
      const ts = L.typescript;
      const base = {
        target: ts.ScriptTarget.ES2020,
        allowNonTsExtensions: true,
        strict: false,
        noImplicitAny: false,
        lib: ['es2020', 'dom', 'dom.iterable'],
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.NodeJs,
        jsx: ts.JsxEmit.React,
      };
      ts.javascriptDefaults.setCompilerOptions({ ...base, allowJs: true, checkJs: true });
      ts.typescriptDefaults.setCompilerOptions({ ...base, allowJs: true, checkJs: false });
      const diag = { noSemanticValidation: false, noSyntaxValidation: false, onlyVisible: false };
      ts.javascriptDefaults.setDiagnosticsOptions(diag);
      ts.typescriptDefaults.setDiagnosticsOptions(diag);
      ts.javascriptDefaults.setEagerModelSync(true);
      ts.typescriptDefaults.setEagerModelSync(true);
      ts.javascriptDefaults.setModeConfiguration?.({
        completionItems: true, hovers: true, documentSymbols: true, definitions: true,
        references: true, documentHighlights: true, rename: true, diagnostics: true,
        documentRangeFormattingEdits: true, signatureHelp: true, onTypeFormattingEdits: true,
        codeActions: true, inlayHints: true,
      });
      ts.javascriptDefaults.addExtraLib(WEB_AUGMENT_DTS, 'inmemory://webneo/web-augment.d.ts');
    }
    if (mode === 'css' && L.css) {
      L.css.cssDefaults.setOptions({
        validate: true,
        lint: {
          compatibleVendorPrefixes: 'ignore',
          vendorPrefix: 'warning',
          duplicateProperties: 'warning',
          emptyRules: 'warning',
          importStatement: 'ignore',
          boxModel: 'ignore',
          universalSelector: 'ignore',
          zeroUnits: 'ignore',
          fontFaceProperties: 'warning',
          hexColorLength: 'error',
          argumentsInColorFunction: 'error',
          unknownProperties: 'warning',
          ieHack: 'ignore',
          unknownVendorSpecificProperties: 'ignore',
          propertyIgnoredDueToDisplay: 'warning',
          important: 'ignore',
          float: 'ignore',
          idSelector: 'ignore',
          unknownAtRules: 'warning',
        },
        completion: { triggerPropertyValueCompletion: true, completePropertyWithSemicolon: true },
      });
    }
    if (mode === 'html' && L.html) {
      L.html.htmlDefaults.setOptions({
        useDefaultDataProvider: true,
        suggest: { html5: true },
      });
    }
    state.configured.add(mode);
  } catch (e) {
    console.warn('[WebNeo LSP] 配置语言服务失败', mode, e);
  }
}

function activate(mode) {
  if (state.active.has(mode)) return Promise.resolve(true);
  if (state.loading.has(mode)) return state.loading.get(mode);
  const task = requireAMD([MODULE_OF_MODE[mode]])
    .then(() => {
      state.active.add(mode);
      configureMode(mode);
      return true;
    })
    .catch((e) => {
      console.warn('[WebNeo LSP] 语言服务加载失败：' + mode, e);
      state.loading.delete(mode);
      return false;
    });
  state.loading.set(mode, task);
  return task;
}

/** 按文件路径激活对应语言服务（fire & forget，失败只打日志）。 */
export function ensureLspFor(path) {
  if (!state.monaco || !path) return Promise.resolve(false);
  const mode = MODE_OF_LANG[fileLang(path)];
  if (!mode) return Promise.resolve(false);
  return activate(mode);
}

/** 打开工程时预热语言服务：HTML/CSS/JSON 立刻起，JS/TS（5MB 编译器）等空闲再起。 */
export function ensureLspForProject(project) {
  if (!state.monaco || !project) return;
  const modes = new Set();
  for (const p of Object.keys(project.files || {})) {
    const mode = MODE_OF_LANG[fileLang(p)];
    if (mode) modes.add(mode);
  }
  for (const mode of modes) {
    if (mode === 'ts') continue;
    activate(mode);
  }
  if (!modes.has('ts') || state.active.has('ts')) return;
  const kick = () => activate('ts');
  if (typeof requestIdleCallback === 'function') requestIdleCallback(kick, { timeout: 2500 });
  else setTimeout(kick, 1500);
}

/** 某个文件刚建好模型 / 刚被创建：激活对应语言服务并跑一遍插件诊断 */
export function refreshModelDiagnostics(path) {
  if (!state.monaco || !path) return false;
  const mode = MODE_OF_LANG[fileLang(path)];
  if (mode) activate(mode);
  const model = safeModels().find((m) => pathOfUri(m.uri) === path);
  if (!model) return false;
  schedulePluginDiagnostics(model);
  return true;
}

/** 解析 inmemory://webneo/<encodeURIComponent(path)> 里的项目路径 */
function pathOfUri(uri) {
  try {
    if (!uri || uri.scheme !== 'inmemory' || uri.authority !== 'webneo') return null;
    return decodeURIComponent(uri.path.replace(/^\//, ''));
  } catch { return null; }
}

/**
 * 汇总项目里的诊断。
 * @returns {{items: Array, errors: number, warnings: number, byPath: Object}}
 */
export function problemsFor(project) {
  const empty = { items: [], errors: 0, warnings: 0, byPath: {} };
  const m = state.monaco;
  if (!m || !project) return empty;
  const MS = m.MarkerSeverity || {};
  let markers = [];
  try { markers = m.editor.getModelMarkers({}); } catch { return empty; }
  const items = [];
  const byPath = {};
  let errors = 0;
  let warnings = 0;
  for (const mk of markers) {
    const path = pathOfUri(mk.resource);
    if (!path || project.files[path] === undefined) continue;
    const sev = mk.severity;
    if (sev !== (MS.Error ?? 8) && sev !== (MS.Warning ?? 4)) continue;
    const isError = sev === (MS.Error ?? 8);
    if (isError) errors += 1; else warnings += 1;
    (byPath[path] = byPath[path] || { errors: 0, warnings: 0 });
    if (isError) byPath[path].errors += 1; else byPath[path].warnings += 1;
    items.push({
      path,
      line: mk.startLineNumber || 1,
      column: mk.startColumn || 1,
      endLine: mk.endLineNumber || mk.startLineNumber || 1,
      message: mk.message || '',
      code: mk.code,
      source: mk.source || '',
      severity: isError ? 'error' : 'warning',
    });
  }
  items.sort((a, b) => (a.path === b.path ? a.line - b.line : a.path.localeCompare(b.path)));
  return { items, errors, warnings, byPath };
}

/* ==========================================================================
   插件侧 LSP 对接（ctx.lsp.interface）
   插件可以：
     1) 读：查语言服务状态、整项目/单文件问题、订阅诊断变化、按文件激活服务、格式化；
     2) 写：给 HTML / CSS / JavaScript / TypeScript / JSON 挂自己的 provider
        （补全、悬停、诊断），和内置语言服务并行生效，随插件停用自动卸载。
   ========================================================================== */

export const LSP_LANGUAGES = ['html', 'css', 'javascript', 'typescript', 'json'];
const LANG_ALIAS = { js: 'javascript', jsx: 'javascript', mjs: 'javascript', ts: 'typescript', htm: 'html', jsonc: 'json', webmanifest: 'json' };

/** 已登记的插件 provider：{ owner, id, language, triggerCharacters, provideCompletionItems, provideHover, provideDiagnostics, disposables } */
const providers = new Set();
const diagTimers = new WeakMap();

function normLang(lang) {
  const l = String(lang || '').toLowerCase();
  return LANG_ALIAS[l] || l;
}

function watchModel(model) {
  if (!model || state.models.has(model)) return;
  state.models.add(model);
  try { model.onDidChangeContent(() => schedulePluginDiagnostics(model)); } catch { /* */ }
}

function providersFor(language, kind) {
  const out = [];
  for (const p of providers) {
    if (p.language !== language) continue;
    if (kind && !p[kind]) continue;
    out.push(p);
  }
  return out;
}

function needsPluginDiagnostics(model) {
  const path = pathOfUri(model?.uri);
  if (!path || !providers.size) return false;
  return providersFor(normLang(fileLang(path)), 'provideDiagnostics').length > 0;
}

function schedulePluginDiagnostics(model) {
  if (!model || !needsPluginDiagnostics(model)) return;
  const prev = diagTimers.get(model);
  if (prev) clearTimeout(prev);
  diagTimers.set(model, setTimeout(() => { diagTimers.delete(model); runPluginDiagnostics(model); }, 320));
}

function clampPos(model, line, column) {
  const ln = Math.max(1, Math.min(Number(line) || 1, model.getLineCount()));
  const maxCol = model.getLineMaxColumn(ln);
  const col = Math.max(1, Math.min(Number(column) || 1, maxCol));
  return { ln, col, maxCol };
}

function toMarker(model, d, prov) {
  const MS = state.monaco?.MarkerSeverity || { Error: 8, Warning: 4, Info: 2, Hint: 1 };
  const sevMap = { error: MS.Error ?? 8, warning: MS.Warning ?? 4, info: MS.Info ?? 2, hint: MS.Hint ?? 1 };
  const sev = sevMap[String(d.severity || 'warning').toLowerCase()] ?? (MS.Warning ?? 4);
  const a = clampPos(model, d.line, d.column);
  let b;
  if (d.endLine) {
    b = clampPos(model, d.endLine, d.endColumn || 1 + 1);
  } else {
    const end = a.col + Math.max(0, Number(d.length) || 0);
    b = { ln: a.ln, col: Math.min(Math.max(end, a.col + 1), a.maxCol), maxCol: a.maxCol };
  }
  if (b.ln < a.ln || (b.ln === a.ln && b.col <= a.col)) b = { ln: a.ln, col: Math.min(a.col + 1, a.maxCol), maxCol: a.maxCol };
  return {
    startLineNumber: a.ln, startColumn: a.col,
    endLineNumber: b.ln, endColumn: b.col,
    message: String(d.message || ''),
    severity: sev,
    source: 'plugin:' + prov.owner,
    code: d.code !== undefined && d.code !== null ? String(d.code) : `plugin.${prov.id}`,
  };
}

function ownerKey(prov) { return `plugin:${prov.owner}:${prov.id}`; }

function runPluginDiagnostics(model) {
  const m = state.monaco;
  if (!m || !model) return;
  let path = null;
  try { path = pathOfUri(model.uri); } catch { path = null; }
  if (!path) return;
  const language = normLang(fileLang(path));
  for (const prov of providersFor(language, 'provideDiagnostics')) {
    let list = [];
    try {
      list = prov.provideDiagnostics({ path, content: model.getValue(), language }) || [];
    } catch (e) {
      console.warn(`[WebNeo LSP] 插件 provider "${prov.owner}/${prov.id}" 诊断出错`, e);
      list = [];
    }
    let markers = [];
    try {
      markers = (Array.isArray(list) ? list : []).filter((d) => d && d.message).map((d) => toMarker(model, d, prov));
    } catch (e) { console.warn('[WebNeo LSP] 诊断转换失败', e); }
    try { m.editor.setModelMarkers(model, ownerKey(prov), markers); } catch (e) { console.warn(e); }
  }
}

const COMPLETION_KIND = {
  text: 'Text', method: 'Method', function: 'Function', constructor: 'Constructor', field: 'Field', variable: 'Variable',
  class: 'Class', interface: 'Interface', module: 'Module', property: 'Property', unit: 'Unit', value: 'Value',
  enum: 'Enum', keyword: 'Keyword', snippet: 'Snippet', color: 'Color', file: 'File', reference: 'Reference',
  folder: 'Folder', enummember: 'EnumMember', constant: 'Constant', struct: 'Struct', event: 'Event', operator: 'Operator',
  typeparam: 'TypeParameter',
};

function wireProvider(prov) {
  const m = state.monaco;
  if (!m || prov.disposables.length) return;
  const L = m.languages || {};
  try {
    if (prov.provideCompletionItems && L.registerCompletionItemProvider) {
      const K = L.CompletionItemKind || {};
      prov.disposables.push(L.registerCompletionItemProvider(prov.language, {
        triggerCharacters: Array.isArray(prov.triggerCharacters) ? prov.triggerCharacters.slice(0, 8).map(String) : undefined,
        provideCompletionItems(model, position) {
          const path = pathOfUri(model.uri);
          if (!path) return { suggestions: [] };
          const word = model.getWordUntilPosition(position);
          const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
          let items = [];
          try {
            items = prov.provideCompletionItems({
              path, content: model.getValue(), language: prov.language,
              line: position.lineNumber, column: position.column,
              offset: model.getOffsetAt(position), word: word.word || '',
            }) || [];
          } catch (e) { console.warn(`[WebNeo LSP] 插件 provider "${prov.owner}/${prov.id}" 补全出错`, e); items = []; }
          const suggestions = [];
          for (const it of Array.isArray(items) ? items : []) {
            if (!it) continue;
            const label = String(it.label ?? '').trim();
            if (!label) continue;
            const kindKey = COMPLETION_KIND[String(it.kind || 'text').toLowerCase()] || 'Text';
            suggestions.push({
              label,
              kind: K[kindKey] ?? K.Text ?? 1,
              insertText: String(it.insertText ?? label),
              detail: it.detail !== undefined ? String(it.detail) : undefined,
              documentation: it.documentation !== undefined ? { value: String(it.documentation) } : undefined,
              sortText: it.sortText !== undefined ? String(it.sortText) : undefined,
              filterText: it.filterText !== undefined ? String(it.filterText) : undefined,
              range: (it.replaceWord === false)
                ? { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: position.column, endColumn: position.column }
                : range,
            });
          }
          return { suggestions };
        },
      }));
    }
    if (prov.provideHover && L.registerHoverProvider) {
      prov.disposables.push(L.registerHoverProvider(prov.language, {
        provideHover(model, position) {
          const path = pathOfUri(model.uri);
          if (!path) return null;
          const wordInfo = model.getWordAtPosition(position);
          let res = null;
          try {
            res = prov.provideHover({ path, content: model.getValue(), language: prov.language, line: position.lineNumber, column: position.column, word: wordInfo?.word || '' });
          } catch (e) { console.warn(`[WebNeo LSP] 插件 provider "${prov.owner}/${prov.id}" 悬停出错`, e); return null; }
          if (res === undefined || res === null || res === '') return null;
          const list = Array.isArray(res) ? res : [res];
          // 只做纯文本/markdown 渲染：isTrusted 永远为 false，避免插件注入 HTML
          const contents = list.filter(Boolean).map((v) => ({ value: String(v), isTrusted: false, supportHtml: false }));
          if (!contents.length) return null;
          const range = wordInfo ? { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: wordInfo.startColumn, endColumn: wordInfo.endColumn } : undefined;
          return { contents, range };
        },
      }));
    }
  } catch (e) { console.warn('[WebNeo LSP] 挂接插件 provider 失败', e); }
}

/**
 * 登记一个插件 LSP provider。
 * @param {string} ownerId 插件 id（用于隔离与自动清理）
 * @param {string} language html | css | javascript | typescript | json
 * @param {object} def { id?, triggerCharacters?, provideCompletionItems?, provideHover?, provideDiagnostics? }
 * @returns {{dispose: Function, id: string, language: string}}
 */
export function registerLspProvider(ownerId, language, def) {
  const lang = normLang(language);
  if (!LSP_LANGUAGES.includes(lang)) throw new Error(`lsp.interface.registerProvider: 不支持的语言 "${language}"（可用：${LSP_LANGUAGES.join(' / ')}）`);
  if (!def || typeof def !== 'object') throw new Error('lsp.interface.registerProvider: 需要 provider 对象');
  const hasAny = ['provideCompletionItems', 'provideHover', 'provideDiagnostics'].some((k) => typeof def[k] === 'function');
  if (!hasAny) throw new Error('lsp.interface.registerProvider: 至少要提供 provideCompletionItems / provideHover / provideDiagnostics 之一');
  const pid = String(def.id || 'provider').slice(0, 48) || 'provider';
  if ([...providers].some((p) => p.owner === ownerId && p.id === pid && p.language === lang)) {
    throw new Error(`lsp.interface.registerProvider: "${pid}" 已在该语言下注册过`);
  }
  const prov = {
    owner: String(ownerId || 'unknown'),
    id: pid,
    language: lang,
    triggerCharacters: def.triggerCharacters || [],
    provideCompletionItems: typeof def.provideCompletionItems === 'function' ? def.provideCompletionItems : null,
    provideHover: typeof def.provideHover === 'function' ? def.provideHover : null,
    provideDiagnostics: typeof def.provideDiagnostics === 'function' ? def.provideDiagnostics : null,
    disposables: [],
  };
  providers.add(prov);
  wireProvider(prov);
  if (prov.provideDiagnostics) {
    for (const model of safeModels()) {
      const path = pathOfUri(model.uri);
      if (path && normLang(fileLang(path)) === lang) schedulePluginDiagnostics(model);
    }
  }
  const handle = {
    id: pid,
    language: lang,
    dispose() {
      if (!providers.has(prov)) return;
      providers.delete(prov);
      for (const d of prov.disposables.splice(0)) { try { d.dispose(); } catch { /* */ } }
      try {
        const m = state.monaco;
        if (m) for (const model of safeModels()) m.editor.setModelMarkers(model, ownerKey(prov), []);
      } catch { /* */ }
      emitProblems();
    },
  };
  prov.handle = handle;
  return handle;
}

/** 插件侧对接接口（plugins.js 里挂成 ctx.lsp.interface） */
export const lspInterface = {
  /** 支持的语言 */
  languages() { return LSP_LANGUAGES.slice(); },
  /** 当前已激活的内置语言服务（html / css / ts / json） */
  activeModes() { return [...state.active]; },
  /** 总览：是否接上 Monaco、已激活服务、问题计数、插件 provider 数 */
  status() {
    const project = state.getProject?.();
    const res = project ? problemsFor(project) : { items: [], errors: 0, warnings: 0 };
    return {
      ready: !!(state.monaco && state.ready),
      active: [...state.active],
      languages: LSP_LANGUAGES.slice(),
      errors: res.errors,
      warnings: res.warnings,
      providers: providers.size,
    };
  },
  /** 内置语言服务各自提供的能力 */
  capabilities() {
    return {
      html: ['completion', 'hover', 'diagnostics', 'format', 'documentLinks'],
      css: ['completion', 'hover', 'diagnostics', 'format'],
      javascript: ['completion', 'hover', 'diagnostics', 'format', 'signatureHelp'],
      typescript: ['completion', 'hover', 'diagnostics', 'format', 'signatureHelp'],
      json: ['diagnostics'],
    };
  },
  /** 问题列表；传 path 只看一个文件。返回 {items, errors, warnings, byPath} */
  problems(path) {
    const project = state.getProject?.();
    const res = project ? problemsFor(project) : { items: [], errors: 0, warnings: 0, byPath: {} };
    if (!path) return res;
    const items = res.items.filter((i) => i.path === path);
    return {
      items,
      errors: items.filter((i) => i.severity === 'error').length,
      warnings: items.filter((i) => i.severity === 'warning').length,
      byPath: { [path]: res.byPath[path] || { errors: 0, warnings: 0 } },
    };
  },
  /** 订阅诊断变化（任何文件的问题新增/消失时回调 fn(snapshot)），返回取消函数 */
  onProblems(fn) {
    if (typeof fn !== 'function') return () => {};
    state.listeners.add(fn);
    return () => state.listeners.delete(fn);
  },
  /** 按路径或语言名激活内置语言服务；返回 Promise<boolean> */
  ensure(target) {
    const t = String(target || '').trim();
    if (!t) return Promise.resolve(false);
    const lang = normLang(t);
    if (LSP_LANGUAGES.includes(lang)) {
      const mode = MODE_OF_LANG[lang];
      return mode ? activate(mode) : Promise.resolve(false);
    }
    return ensureLspFor(t);
  },
  /** 已登记的插件 provider 列表 */
  providers(language) {
    const lang = language ? normLang(language) : null;
    return [...providers].filter((p) => !lang || p.language === lang).map((p) => ({
      owner: p.owner, id: p.id, language: p.language,
      capabilities: ['provideCompletionItems', 'provideHover', 'provideDiagnostics'].filter((k) => p[k]).map((k) => ({
        provideCompletionItems: 'completion', provideHover: 'hover', provideDiagnostics: 'diagnostics',
      }[k])),
    }));
  },
  registerProvider(language, def) { return registerLspProvider('anonymous', language, def); },
};
