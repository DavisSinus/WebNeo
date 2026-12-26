// WebNeo · 浏览器内 LSP 层（HTML / CSS / JS·TS / JSON / PHP）
//
// 直接复用 vendor/monaco 里自带的 VS Code 语言服务，一个字节都不联网：
//   vs/language/html/htmlMode        → vscode-html-languageservice（补全标签/属性、悬停、格式化、内嵌 CSS·JS 诊断）
//   vs/language/css/cssMode          → vscode-css-languageservice（补全属性/取值、悬停、格式化、语法诊断）
//   vs/language/typescript/tsMode    → TypeScript 语言服务（JS 语义补全、悬停、签名、语义诊断、格式化）
//   vs/language/json/jsonMode        → vscode-json-languageservice（顺手带上，webmanifest 也受益）
//
//   php                             → 内置 PHP 语言服务（见下方「PHP 语言服务」：语法高亮 + 两层语法诊断 +
//                                      补全 / 悬停 / 签名帮助；真实语法解析复用内置 PHP 8.4 运行时）
//
// 每种语言按需懒加载：只有真的打开对应文件才会拉起对应 worker，手机端首屏不受影响。

import { fileLang } from './ui.js';
import { lintPhpSource } from './php.js';

const MODULE_OF_MODE = {
  html: 'vs/language/html/htmlMode',
  css: 'vs/language/css/cssMode',
  ts: 'vs/language/typescript/tsMode',
  json: 'vs/language/json/jsonMode',
  php: 'vs/basic-languages/php/php',
};

const MODE_OF_LANG = {
  html: 'html',
  css: 'css',
  javascript: 'ts',
  typescript: 'ts',
  json: 'json',
  php: 'php',
};

const LANG_OF_MODE = {
  html: ['html'],
  css: ['css'],
  ts: ['javascript', 'typescript'],
  json: ['json'],
  php: ['php'],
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
  // PHP 语言 id 先同步登记好，之后用 fileLang() 建的 'php' 模型不会退回 plaintext
  registerPhpLanguageShell();
  for (const model of safeModels()) {
    if (needsPluginDiagnostics(model)) schedulePluginDiagnostics(model);
    const p = pathOfUri(model.uri);
    if (p && fileLang(p) === 'php') schedulePhpLint(model);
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
  const task = (mode === 'php' ? activatePhp() : requireAMD([MODULE_OF_MODE[mode]]))
    .then(() => {
      state.active.add(mode);
      configureMode(mode);
      if (mode === 'php') state.onChange?.();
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
  if (mode === 'php') schedulePhpLint(model);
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
   PHP 语言服务（内置，无 worker）
   --------------------------------------------------------------------------
   1) 语法高亮 / 括号自动闭合：复用 vendor/monaco 里自带的 basic-languages/php（Monarch）。
   2) 语法诊断（两层）：
        · 即时词法检查（纯 JS，随敲随出）：未闭合字符串 / 注释 / heredoc、括号不配对、缺少 <?php；
        · 真实 PHP 解析（复用内置 PHP 8.4 运行时的 token_get_all + TOKEN_PARSE，防抖 ~0.7s 后跑），
          给出 PHP 编译器原生的 ParseError 行号与信息；运行时不可用时自动退回词法检查。
   3) 智能提示：补全（关键字 / 内置函数 / 超全局变量 / 当前文件里的变量·函数·类·常量 / 片段）、
      悬停（内置函数签名+中文说明、PHPDoc、超全局变量、关键字）、签名帮助（内置与自定义函数）。
   4) 插件可继续通过 ctx.lsp.interface.registerProvider('php', …) 叠加自己的补全 / 悬停 / 诊断。
   ========================================================================== */

const PHP_MARKER_OWNER_LEX = 'webneo-php-syntax';
const PHP_MARKER_OWNER_PARSE = 'webneo-php-parser';

let phpLangShellRegistered = false;
let phpIntellisenseRegistered = false;
const phpLintState = new WeakMap(); // model -> { timer, deepTimer, deepVersion }

function registerPhpLanguageShell() {
  const m = state.monaco;
  if (!m || phpLangShellRegistered) return;
  phpLangShellRegistered = true;
  try {
    const L = m.languages;
    if (!L.getLanguages().some((l) => l.id === 'php')) {
      L.register({ id: 'php', extensions: ['.php', '.phtml', '.php3', '.php4', '.php5', '.php7', '.inc'], aliases: ['PHP', 'php'] });
    }
    L.setLanguageConfiguration('php', {
      comments: { lineComment: '//', blockComment: ['/*', '*/'] },
      brackets: [['{', '}'], ['[', ']'], ['(', ')']],
      autoClosingPairs: [
        { open: '{', close: '}' }, { open: '[', close: ']' }, { open: '(', close: ')' },
        { open: '"', close: '"', notIn: ['string'] }, { open: "'", close: "'", notIn: ['string', 'comment'] },
        { open: '/*', close: '*/', notIn: ['string'] },
      ],
      surroundingPairs: [
        { open: '{', close: '}' }, { open: '[', close: ']' }, { open: '(', close: ')' },
        { open: '"', close: '"' }, { open: "'", close: "'" },
      ],
      indentationRules: {
        increaseIndentPattern: /^.*\{[^}"'`]*$|^\s*<\?(?:php)?\s*$/i,
        decreaseIndentPattern: /^\s*\}|^\s*\)/,
      },
      wordPattern: /(-?\d*\.\d\w*)|([^`~!@#%^&*()\-=+\[{\]}\\|;:'",.<>/?\s]+)/g,
    });
  } catch (e) { console.warn('[WebNeo LSP] PHP 语言配置注册失败', e); }
}

async function activatePhp() {
  const m = state.monaco;
  registerPhpLanguageShell();
  const [def] = await requireAMD(['vs/basic-languages/php/php']);
  const L = m.languages;
  if (def && def.conf) {
    // 保留 basic-languages 自带的 conf（注释 / 括号 / 自动闭合对），补上缩进规则
    L.setLanguageConfiguration('php', {
      ...def.conf,
      indentationRules: {
        increaseIndentPattern: /^.*\{[^}"'`]*$|^\s*<\?(?:php)?\s*$/i,
        decreaseIndentPattern: /^\s*\}|^\s*\)/,
      },
    });
  }
  if (def && def.language) L.setMonarchTokensProvider('php', def.language);
  // 语言注册前建的模型可能已回退成 plaintext，这里纠正回来
  for (const model of safeModels()) {
    const path = pathOfUri(model.uri);
    if (path && fileLang(path) === 'php') {
      try { if (model.getLanguageId && model.getLanguageId() !== 'php') m.editor.setModelLanguage(model, 'php'); } catch { /* */ }
    }
  }
  registerPhpIntellisense();
  for (const model of safeModels()) {
    const path = pathOfUri(model.uri);
    if (path && fileLang(path) === 'php') schedulePhpLint(model);
  }
}

/* ------------------------------ 语法诊断 ------------------------------ */

function phpIndexLines(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function phpPosAt(starts, idx) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= idx) lo = mid; else hi = mid - 1;
  }
  return { line: lo + 1, column: idx - starts[lo] + 1 };
}

/**
 * 轻量 PHP 词法检查（纯 JS，毫秒级）：
 *   · 缺少 <?php 开始标签
 *   · 未闭合的单/双引号字符串、反引号字符串、块注释、heredoc/nowdoc
 *   · 未匹配的 { } ( ) [ ]（多出的右括号 / 末尾未闭合的左括号）
 * 返回 [{ line, column, length, message, severity, code }]。
 */
export function phpLexLint(src) {
  const text = String(src ?? '');
  const items = [];
  const n = text.length;
  const starts = phpIndexLines(text);
  const at = (idx) => phpPosAt(starts, idx);
  const report = (idx, message, severity = 'error', code = 'php.syntax', len = 1) => {
    const p = at(idx);
    items.push({ line: p.line, column: p.column, length: len, message, severity, code });
  };
  if (!text.trim()) return items;

  let i = 0;
  let mode = 'html';
  let sawTag = false;
  const stack = [];
  const pairName = { '{': '}', '(': ')', '[': ']' };

  while (i < n) {
    if (mode === 'html') {
      const open = text.indexOf('<?', i);
      if (open < 0) break;
      const head = text.slice(open, open + 6).toLowerCase();
      if (head.startsWith('<?xml')) { i = open + 5; continue; }
      sawTag = true;
      if (head.startsWith('<?php')) i = open + 5;
      else if (text[open + 2] === '=') i = open + 3;
      else i = open + 2;
      mode = 'php';
      continue;
    }
    // ---- 当前在 PHP 代码里 ----
    const ch = text[i];
    const two = text.slice(i, i + 2);
    if (two === '?>') { mode = 'html'; i += 2; continue; }
    // 行注释 // 或 #（#[ 是 PHP 8 属性，不算注释）
    if (two === '//' || (ch === '#' && text[i + 1] !== '[')) {
      let j = text.indexOf('\n', i);
      if (j < 0) j = n;
      const closeTag = text.indexOf('?>', i);
      if (closeTag >= 0 && closeTag < j) j = closeTag;
      i = j;
      continue;
    }
    // 块注释
    if (two === '/*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) { report(i, '未闭合的块注释 /*（缺少 */）', 'error', 'php.unclosed-comment', 2); i = n; break; }
      i = end + 2;
      continue;
    }
    // heredoc / nowdoc
    if (text.slice(i, i + 3) === '<<<') {
      const m = /^<<<[ \t]*(['"]?)([A-Za-z_]\w*)\1[ \t]*\r?\n/.exec(text.slice(i, i + 96));
      if (m) {
        const label = m[2];
        const bodyStart = i + m[0].length;
        const re = new RegExp('(^|\\n)[ \\t]*' + label + '(?![A-Za-z0-9_])');
        const mm = re.exec(text.slice(bodyStart));
        if (!mm) { report(i, '未闭合的 heredoc / nowdoc（缺少结束标记 ' + label + '）', 'error', 'php.unclosed-heredoc', 3); i = n; break; }
        // 结束标记在下一行行首，跳过整行标记
        i = bodyStart + mm.index + mm[0].length;
        continue;
      }
    }
    // 字符串
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      let j = i + 1;
      let closed = false;
      while (j < n) {
        const c = text[j];
        if (c === '\\') { j += 2; continue; }
        if (c === quote) { closed = true; break; }
        j++;
      }
      if (!closed) {
        const label = quote === "'" ? '单引号字符串' : quote === '"' ? '双引号字符串' : '反引号字符串';
        report(i, '未闭合的' + label, 'error', 'php.unclosed-string', 1);
        i = n;
        break;
      }
      i = j + 1;
      continue;
    }
    // 括号配对
    if (ch === '{' || ch === '(' || ch === '[') {
      stack.push({ ch, idx: i });
      i++;
      continue;
    }
    if (ch === '}' || ch === ')' || ch === ']') {
      const open = ch === '}' ? '{' : ch === ')' ? '(' : '[';
      if (!stack.length) {
        report(i, `多余的 '${ch}'：没有对应打开的 '${open}'`, 'error', 'php.unmatched-bracket', 1);
      } else if (stack[stack.length - 1].ch === open) {
        stack.pop();
      } else {
        // 在栈里找最近的同类 opener
        let k = stack.length - 1;
        while (k >= 0 && stack[k].ch !== open) k--;
        if (k < 0) {
          const top = stack[stack.length - 1];
          const topPos = at(top.idx);
          report(i, `'${ch}' 与第 ${topPos.line} 行的 '${top.ch}' 不匹配`, 'error', 'php.mismatched-bracket', 1);
        } else {
          while (stack.length - 1 > k) {
            const un = stack.pop();
            const up = at(un.idx);
            report(un.idx, `未闭合的 '${un.ch}'（在第 ${up.line} 行，缺少 '${pairName[un.ch]}'）`, 'error', 'php.unclosed-bracket', 1);
          }
          stack.pop();
        }
      }
      i++;
      continue;
    }
    i++;
  }
  // 到文件末尾仍未闭合的左括号
  while (stack.length) {
    const un = stack.pop();
    report(un.idx, `未闭合的 '${un.ch}'（缺少 '${pairName[un.ch]}'）`, 'error', 'php.unclosed-bracket', 1);
  }
  if (!sawTag) {
    items.push({ line: 1, column: 1, length: 4, message: '缺少 <?php 开始标签：PHP 会把整个文件当作纯文本输出', severity: 'warning', code: 'php.no-open-tag' });
  }
  items.sort((a, b) => a.line - b.line || a.column - b.column);
  return items;
}

function markersFromLexFor(model, items) {
  const MS = state.monaco?.MarkerSeverity || { Error: 8, Warning: 4 };
  return items.map((it) => {
    const line = Math.max(1, Math.min(Number(it.line) || 1, model.getLineCount()));
    const maxCol = model.getLineMaxColumn(line);
    const col = Math.max(1, Math.min(Number(it.column) || 1, maxCol));
    const len = Math.max(1, Number(it.length) || 1);
    const endCol = Math.min(maxCol, Math.max(col + 1, col + len));
    return {
      startLineNumber: line, startColumn: col,
      endLineNumber: line, endColumn: endCol,
      message: it.message,
      severity: it.severity === 'warning' ? (MS.Warning ?? 4) : (MS.Error ?? 8),
      source: 'PHP',
      code: it.code || 'php.syntax',
    };
  });
}

function setPhpMarkers(model, owner, markers) {
  try { state.monaco?.editor.setModelMarkers(model, owner, markers); } catch (e) { console.warn('[WebNeo LSP] 写入 PHP 诊断失败', e); }
}

function phpStateOf(model) {
  let st = phpLintState.get(model);
  if (!st) { st = { timer: 0, deepTimer: 0, deepVersion: -1 }; phpLintState.set(model, st); }
  return st;
}

function schedulePhpLint(model) {
  if (!model) return;
  const st = phpStateOf(model);
  if (st.timer) clearTimeout(st.timer);
  st.timer = setTimeout(() => { st.timer = 0; runPhpLint(model); }, 220);
}

function runPhpLint(model) {
  const m = state.monaco;
  if (!m || !model || model.isDisposed?.()) return;
  const ver = model.getVersionId ? model.getVersionId() : model.getAlternativeVersionId();
  const st = phpStateOf(model);
  // 内容变了：旧的「真实解析」结果已过期，先撤掉，用即时词法结果顶上
  if (st.deepVersion !== ver) {
    st.deepVersion = -1;
    setPhpMarkers(model, PHP_MARKER_OWNER_PARSE, []);
    setPhpMarkers(model, PHP_MARKER_OWNER_LEX, markersFromLexFor(model, phpLexLint(model.getValue())));
  }
  if (st.deepTimer) clearTimeout(st.deepTimer);
  st.deepTimer = setTimeout(async () => {
    st.deepTimer = 0;
    if (!model || model.isDisposed?.() || !state.active.has('php')) return;
    const content = model.getValue();
    if (content.length > 400 * 1024) return; // 超大文件只做即时词法检查
    const checkVer = model.getVersionId ? model.getVersionId() : model.getAlternativeVersionId();
    let res;
    try { res = await lintPhpSource(content); } catch (e) { res = { ok: true, skipped: true, reason: String(e && e.message || e) }; }
    if (!model || model.isDisposed?.()) return;
    const nowVer = model.getVersionId ? model.getVersionId() : model.getAlternativeVersionId();
    if (nowVer !== checkVer) { schedulePhpLint(model); return; }
    if (!res || res.skipped) return; // 运行时不可用：保留即时词法诊断
    if (res.ok === false) {
      const line = Math.max(1, Math.min(Number(res.line) || 1, model.getLineCount()));
      const text = model.getLineContent(line);
      const firstNonWs = Math.max(0, text.search(/\S/));
      const col = firstNonWs + 1;
      const len = Math.max(1, text.trim().length || 1);
      setPhpMarkers(model, PHP_MARKER_OWNER_LEX, []);
      setPhpMarkers(model, PHP_MARKER_OWNER_PARSE, [{
        startLineNumber: line, startColumn: col,
        endLineNumber: line, endColumn: Math.min(model.getLineMaxColumn(line), col + len),
        message: 'PHP 语法错误：' + String(res.message || 'syntax error'),
        severity: m.MarkerSeverity?.Error ?? 8,
        source: 'PHP 8.4',
        code: 'php.parse',
      }]);
      st.deepVersion = nowVer;
    } else {
      setPhpMarkers(model, PHP_MARKER_OWNER_LEX, []);
      setPhpMarkers(model, PHP_MARKER_OWNER_PARSE, []);
      st.deepVersion = nowVer;
    }
  }, 720);
}

/* --------------------------- 内置函数 / 关键字数据 --------------------------- */

const PHP_KEYWORDS = {
  abstract: '抽象类或抽象方法修饰符', and: '逻辑与（低优先级）', array: '数组类型 / array() 构造', as: '别名（use … as …）或 foreach 的键值绑定',
  break: '跳出循环或 switch', callable: '可调用类型（函数名 / 闭包 / [对象, 方法]）', case: 'switch 分支', catch: '捕获异常', class: '定义类',
  clone: '克隆对象', const: '定义常量', continue: '进入下一次循环', declare: '设置执行指令（strict_types=1 等）', default: 'switch 默认分支 / 参数默认值',
  do: 'do…while 循环', echo: '输出内容', else: '条件不成立分支', elseif: 'else if 合并写法', empty: '判断变量是否为空', enum: '定义枚举（PHP 8.1+）',
  extends: '继承父类 / 接口', final: '禁止被继承或重写', finally: '无论是否异常都会执行', fn: '箭头函数 fn($x) => 表达式', for: 'for 循环',
  foreach: '遍历数组或对象', function: '定义函数或闭包', global: '在函数内引用全局变量', if: '条件语句', implements: '实现接口',
  include: '引入文件（失败给警告）', include_once: '仅引入一次（失败给警告）', instanceof: '判断对象是否属于某类', interface: '定义接口',
  isset: '判断变量是否已设置且不为 null', list: '解构数组赋值', match: '表达式分支匹配（PHP 8.0+）', namespace: '声明命名空间', new: '实例化对象',
  or: '逻辑或（低优先级）', print: '输出字符串', private: '私有成员', protected: '受保护成员', public: '公开成员',
  readonly: '只读属性（PHP 8.1+）', require: '引入文件（失败致命错误）', require_once: '仅引入一次（失败致命错误）', return: '返回值 / 结束函数',
  static: '静态成员 / 静态变量', switch: '多分支选择', throw: '抛出异常', trait: '定义代码复用 trait', try: '尝试执行可能抛异常的代码',
  unset: '销毁变量或数组元素', use: '引入命名空间 / trait', var: '旧式属性声明', while: 'while 循环', xor: '逻辑异或', yield: '生成器产出值',
  true: '布尔真', false: '布尔假', null: '空值',
};

const PHP_SUPERGLOBALS = [
  ['$GLOBALS', 'array', '所有全局变量的引用数组'],
  ['$_SERVER', 'array', '服务器与请求信息（REQUEST_METHOD、REQUEST_URI、SCRIPT_NAME 等）'],
  ['$_GET', 'array', 'URL 查询参数'],
  ['$_POST', 'array', 'POST 表单数据'],
  ['$_FILES', 'array', '上传的文件信息'],
  ['$_REQUEST', 'array', '合并的 GET / POST / COOKIE 数据'],
  ['$_SESSION', 'array', '当前会话数据（需先 session_start()）'],
  ['$_ENV', 'array', '环境变量'],
  ['$_COOKIE', 'array', 'Cookie 数据'],
  ['$argv', 'array', '命令行参数（CLI）'],
  ['$argc', 'int', '命令行参数个数（CLI）'],
  ['$http_response_header', 'array', '最近一次 HTTP 请求的响应头'],
];
const PHP_SUPERGLOBAL_MAP = Object.fromEntries(PHP_SUPERGLOBALS.map(([name, type, desc]) => [name, { type, desc }]));

// [name, params, returnType, 中文说明]
const PHP_BUILTINS = [
  ['strlen', 'string $string', 'int', '返回字符串的字节长度'],
  ['strtoupper', 'string $string', 'string', '把字符串转成大写（ASCII）'],
  ['strtolower', 'string $string', 'string', '把字符串转成小写（ASCII）'],
  ['ucfirst', 'string $string', 'string', '把首字母转成大写'],
  ['lcfirst', 'string $string', 'string', '把首字母转成小写'],
  ['ucwords', 'string $string, string $separators = " \\t\\r\\n\\f\\v"', 'string', '把每个单词的首字母转成大写'],
  ['trim', 'string $string, string $characters = " \\n\\r\\t\\v\\0\\x0B"', 'string', '去掉字符串两端的空白（或指定字符）'],
  ['ltrim', 'string $string, string $characters = " \\n\\r\\t\\v\\0\\x0B"', 'string', '去掉字符串左端的空白'],
  ['rtrim', 'string $string, string $characters = " \\n\\r\\t\\v\\0\\x0B"', 'string', '去掉字符串右端的空白'],
  ['substr', 'string $string, int $offset, ?int $length = null', 'string', '截取子字符串'],
  ['substr_count', 'string $haystack, string $needle', 'int', '统计子串出现次数'],
  ['strpos', 'string $haystack, string $needle, int $offset = 0', 'int|false', '查找子串首次出现的位置'],
  ['strrpos', 'string $haystack, string $needle, int $offset = 0', 'int|false', '查找子串最后一次出现的位置'],
  ['stripos', 'string $haystack, string $needle, int $offset = 0', 'int|false', '忽略大小写查找子串位置'],
  ['str_contains', 'string $haystack, string $needle', 'bool', '判断字符串是否包含另一段字符串（PHP 8+）'],
  ['str_starts_with', 'string $haystack, string $needle', 'bool', '判断字符串是否以某段内容开头（PHP 8+）'],
  ['str_ends_with', 'string $haystack, string $needle', 'bool', '判断字符串是否以某段内容结尾（PHP 8+）'],
  ['str_replace', 'array|string $search, array|string $replace, array|string $subject, int &$count = null', 'string|array', '替换字符串中的子串'],
  ['str_ireplace', 'array|string $search, array|string $replace, array|string $subject, int &$count = null', 'string|array', '忽略大小写替换子串'],
  ['str_repeat', 'string $string, int $times', 'string', '重复字符串指定次数'],
  ['str_pad', 'string $string, int $length, string $pad_string = " ", int $pad_type = STR_PAD_RIGHT', 'string', '把字符串填充到指定长度'],
  ['str_split', 'string $string, int $length = 1', 'array', '把字符串拆分成数组'],
  ['strrev', 'string $string', 'string', '反转字符串'],
  ['sprintf', 'string $format, mixed ...$values', 'string', '按格式返回格式化字符串'],
  ['printf', 'string $format, mixed ...$values', 'int', '按格式直接输出字符串'],
  ['vsprintf', 'string $format, array $values', 'string', '用数组参数格式化字符串'],
  ['number_format', 'float $num, int $decimals = 0, ?string $decimal_separator = ".", ?string $thousands_separator = ","', 'string', '格式化数字（千分位 / 小数位）'],
  ['htmlspecialchars', 'string $string, int $flags = ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML401, ?string $encoding = null, bool $double_encode = true', 'string', '把 HTML 特殊字符转成实体，防止 XSS'],
  ['htmlentities', 'string $string, int $flags = ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML401, ?string $encoding = null, bool $double_encode = true', 'string', '把所有适用字符转成 HTML 实体'],
  ['html_entity_decode', 'string $string, int $flags = ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML401, ?string $encoding = null', 'string', '把 HTML 实体还原成字符'],
  ['strip_tags', 'string $string, array|string|null $allowed_tags = null', 'string', '去掉 HTML 与 PHP 标签'],
  ['nl2br', 'string $string, bool $use_xhtml = true', 'string', '把换行转成 <br>'],
  ['addslashes', 'string $string', 'string', '在引号等字符前加反斜杠'],
  ['explode', 'string $separator, string $string, int $limit = PHP_INT_MAX', 'array', '按分隔符把字符串拆成数组'],
  ['implode', 'string $separator, array $array', 'string', '用分隔符把数组拼成字符串'],
  ['json_encode', 'mixed $value, int $flags = 0, int $depth = 512', 'string|false', '把 PHP 值编码成 JSON 字符串'],
  ['json_decode', 'string $json, ?bool $associative = null, int $depth = 512, int $flags = 0', 'mixed', '把 JSON 字符串解码成 PHP 值'],
  ['base64_encode', 'string $string', 'string', 'Base64 编码'],
  ['base64_decode', 'string $string, bool $strict = false', 'string|false', 'Base64 解码'],
  ['urlencode', 'string $string', 'string', 'URL 编码（空格转 +）'],
  ['rawurlencode', 'string $string', 'string', 'RFC 3986 URL 编码'],
  ['urldecode', 'string $string', 'string', 'URL 解码'],
  ['http_build_query', 'array|object $data, string $numeric_prefix = "", ?string $arg_separator = null, int $encoding_type = PHP_QUERY_RFC1738', 'string', '把数组生成 URL 查询字符串'],
  ['parse_url', 'string $url, int $component = -1', 'array|string|int|false|null', '解析 URL 的各个组成部分'],
  ['header', 'string $header, bool $replace = true, int $response_code = 0', 'void', '发送原始 HTTP 头'],
  ['setcookie', 'string $name, string $value = "", int|array $expires_or_options = 0, string $path = "", string $domain = "", bool $secure = false, bool $httponly = false', 'bool', '发送 Cookie'],
  ['session_start', 'array $options = []', 'bool', '启动或恢复 PHP 会话'],
  ['session_destroy', '', 'bool', '销毁当前会话中的所有数据'],
  ['session_regenerate_id', 'bool $delete_old_session = false', 'bool', '换发新的会话 ID'],
  ['session_id', '?string $id = null', 'string|false', '获取或设置当前会话 ID'],
  ['session_status', '', 'int', '返回会话状态（PHP_SESSION_NONE / ACTIVE / DISABLED）'],
  ['password_hash', 'string $password, string|int|null $algo, array $options = []', 'string', '生成密码哈希（推荐 PASSWORD_DEFAULT）'],
  ['password_verify', 'string $password, string $hash', 'bool', '校验密码与哈希是否匹配'],
  ['hash', 'string $algo, string $data, bool $binary = false, array $options = []', 'string', '计算散列值（sha256 / md5 等）'],
  ['hash_equals', 'string $known_string, string $user_string', 'bool', '恒定时间比较两个字符串'],
  ['md5', 'string $string, bool $binary = false', 'string', '计算 MD5 散列'],
  ['sha1', 'string $string, bool $binary = false', 'string', '计算 SHA-1 散列'],
  ['rand', 'int $min, int $max', 'int', '生成随机整数'],
  ['mt_rand', 'int $min, int $max', 'int', '生成更快的随机整数'],
  ['random_int', 'int $min, int $max', 'int', '生成密码学安全的随机整数'],
  ['random_bytes', 'int $length', 'string', '生成密码学安全的随机字节'],
  ['uniqid', 'string $prefix = "", bool $more_entropy = false', 'string', '生成基于时间的唯一 ID'],
  ['time', '', 'int', '当前 Unix 时间戳（秒）'],
  ['microtime', 'bool $as_float = false', 'string|float', '当前 Unix 时间戳（微秒）'],
  ['date', 'string $format, ?int $timestamp = null', 'string', '按格式格式化日期时间'],
  ['strtotime', 'string $datetime, ?int $baseTimestamp = null', 'int|false', '把日期时间字符串解析成时间戳'],
  ['mktime', 'int $hour, ?int $minute = null, ?int $second = null, ?int $month = null, ?int $day = null, ?int $year = null', 'int|false', '根据日期时间取时间戳'],
  ['date_default_timezone_set', 'string $timezoneId', 'bool', '设置默认时区（如 Asia/Shanghai）'],
  ['count', 'Countable|array $value, int $mode = COUNT_NORMAL', 'int', '统计数组或 Countable 对象的元素个数'],
  ['sizeof', 'Countable|array $value, int $mode = COUNT_NORMAL', 'int', 'count() 的别名'],
  ['array_push', 'array &$array, mixed ...$values', 'int', '把一个或多个元素压入数组末尾'],
  ['array_pop', 'array &$array', 'mixed', '弹出并返回数组最后一个元素'],
  ['array_shift', 'array &$array', 'mixed', '移除并返回数组第一个元素'],
  ['array_unshift', 'array &$array, mixed ...$values', 'int', '在数组开头插入元素'],
  ['array_slice', 'array $array, int $offset, ?int $length = null, bool $preserve_keys = false', 'array', '截取数组片段'],
  ['array_splice', 'array &$array, int $offset, ?int $length = null, mixed $replacement = []', 'array', '移除并替换数组片段'],
  ['array_merge', 'array ...$arrays', 'array', '合并一个或多个数组'],
  ['array_keys', 'array $array, mixed $filter_value = null, bool $strict = false', 'array', '返回数组的所有键名'],
  ['array_values', 'array $array', 'array', '返回数组的所有值'],
  ['array_map', '?callable $callback, array $array, array ...$arrays', 'array', '对数组每个元素应用回调'],
  ['array_filter', 'array $array, ?callable $callback = null, int $mode = 0', 'array', '用回调过滤数组元素'],
  ['array_reduce', 'array $array, callable $callback, mixed $initial = null', 'mixed', '用回调把数组归约为单个值'],
  ['array_search', 'mixed $needle, array $haystack, bool $strict = false', 'int|string|false', '在数组中搜索值并返回键名'],
  ['in_array', 'mixed $needle, array $haystack, bool $strict = false', 'bool', '判断值是否存在于数组中'],
  ['array_key_exists', 'string|int $key, array $array', 'bool', '判断键名是否存在'],
  ['array_unique', 'array $array, int $flags = SORT_STRING', 'array', '去除数组中的重复值'],
  ['array_reverse', 'array $array, bool $preserve_keys = false', 'array', '反转数组顺序'],
  ['array_sum', 'array $array', 'int|float', '计算数组元素之和'],
  ['array_column', 'array $array, int|string|null $column_key, int|string|null $index_key = null', 'array', '取出二维数组中的某一列'],
  ['array_combine', 'array $keys, array $values', 'array', '用键数组和值数组组合成新数组'],
  ['array_chunk', 'array $array, int $length, bool $preserve_keys = false', 'array', '把数组分割成固定大小的块'],
  ['array_fill', 'int $start_index, int $count, mixed $value', 'array', '用值填充数组'],
  ['array_is_list', 'array $array', 'bool', '判断数组是否为连续数字索引列表（PHP 8.1+）'],
  ['range', 'string|int|float $start, string|int|float $end, int|float $step = 1', 'array', '生成连续范围的数组'],
  ['sort', 'array &$array, int $flags = SORT_REGULAR', 'bool', '对数组升序排序（重排键名）'],
  ['rsort', 'array &$array, int $flags = SORT_REGULAR', 'bool', '对数组降序排序'],
  ['asort', 'array &$array, int $flags = SORT_REGULAR', 'bool', '保持键值关联的升序排序'],
  ['ksort', 'array &$array, int $flags = SORT_REGULAR', 'bool', '按键名排序'],
  ['usort', 'array &$array, callable $callback', 'bool', '用自定义比较函数排序'],
  ['isset', 'mixed $var, mixed ...$vars', 'bool', '判断变量已设置且不为 null'],
  ['unset', 'mixed $var, mixed ...$vars', 'void', '销毁变量或数组元素'],
  ['is_array', 'mixed $value', 'bool', '判断是否为数组'],
  ['is_string', 'mixed $value', 'bool', '判断是否为字符串'],
  ['is_int', 'mixed $value', 'bool', '判断是否为整数'],
  ['is_float', 'mixed $value', 'bool', '判断是否为浮点数'],
  ['is_numeric', 'mixed $value', 'bool', '判断是否为数字或数字字符串'],
  ['is_bool', 'mixed $value', 'bool', '判断是否为布尔值'],
  ['is_null', 'mixed $value', 'bool', '判断是否为 null'],
  ['is_object', 'mixed $value', 'bool', '判断是否为对象'],
  ['is_callable', 'mixed $value', 'bool', '判断是否为可调用结构'],
  ['intval', 'mixed $value, int $base = 10', 'int', '把值转成整数'],
  ['floatval', 'mixed $value', 'float', '把值转成浮点数'],
  ['strval', 'mixed $value', 'string', '把值转成字符串'],
  ['boolval', 'mixed $value', 'bool', '把值转成布尔值'],
  ['abs', 'int|float $num', 'int|float', '绝对值'],
  ['ceil', 'int|float $num', 'float', '向上取整'],
  ['floor', 'int|float $num', 'float', '向下取整'],
  ['round', 'int|float $num, int $precision = 0, int $mode = PHP_ROUND_HALF_UP', 'float', '四舍五入'],
  ['max', 'mixed $value, mixed ...$values', 'mixed', '返回一组值中的最大值'],
  ['min', 'mixed $value, mixed ...$values', 'mixed', '返回一组值中的最小值'],
  ['pow', 'mixed $num, mixed $exponent', 'int|float', '幂运算'],
  ['sqrt', 'float $num', 'float', '平方根'],
  ['intdiv', 'int $num1, int $num2', 'int', '整数除法'],
  ['file_get_contents', 'string $filename, bool $use_include_path = false, ?resource $context = null, int $offset = 0, ?int $length = null', 'string|false', '把整个文件读入字符串'],
  ['file_put_contents', 'string $filename, mixed $data, int $flags = 0, ?resource $context = null', 'int|false', '把数据写入文件'],
  ['file_exists', 'string $filename', 'bool', '判断文件或目录是否存在'],
  ['file', 'string $filename, int $flags = 0, ?resource $context = null', 'array|false', '把整个文件读入数组（按行）'],
  ['fopen', 'string $filename, string $mode, bool $use_include_path = false, ?resource $context = null', 'resource|false', '打开文件或 URL'],
  ['fclose', 'resource $stream', 'bool', '关闭文件指针'],
  ['fgets', 'resource $stream, ?int $length = null', 'string|false', '从文件读取一行'],
  ['fwrite', 'resource $stream, string $data, ?int $length = null', 'int|false', '写入文件'],
  ['fread', 'resource $stream, int $length', 'string|false', '读取文件内容'],
  ['unlink', 'string $filename, ?resource $context = null', 'bool', '删除文件'],
  ['mkdir', 'string $directory, int $permissions = 0777, bool $recursive = false, ?resource $context = null', 'bool', '创建目录'],
  ['rmdir', 'string $directory, ?resource $context = null', 'bool', '删除空目录'],
  ['scandir', 'string $directory, int $sorting_order = SCANDIR_SORT_ASCENDING, ?resource $context = null', 'array|false', '列出目录中的文件和子目录'],
  ['glob', 'string $pattern, int $flags = 0', 'array|false', '按通配符查找文件'],
  ['basename', 'string $path, string $suffix = ""', 'string', '返回路径中的文件名部分'],
  ['dirname', 'string $path, int $levels = 1', 'string', '返回路径中的目录部分'],
  ['pathinfo', 'string $path, int $flags = PATHINFO_ALL', 'array|string', '返回路径的组成部分信息'],
  ['realpath', 'string $path', 'string|false', '返回规范化的绝对路径'],
  ['copy', 'string $from, string $to, ?resource $context = null', 'bool', '复制文件'],
  ['rename', 'string $from, string $to, ?resource $context = null', 'bool', '重命名或移动文件'],
  ['move_uploaded_file', 'string $from, string $to', 'bool', '把上传的临时文件移动到目标位置'],
  ['filter_var', 'mixed $value, int $filter = FILTER_DEFAULT, array|int $options = 0', 'mixed', '用过滤器校验或净化值（如 FILTER_VALIDATE_EMAIL）'],
  ['filter_input', 'int $type, string $var_name, int $filter = FILTER_DEFAULT, array|int $options = 0', 'mixed', '从 GET / POST / COOKIE 等读取并过滤输入'],
  ['preg_match', 'string $pattern, string $subject, array &$matches = null, int $flags = 0, int $offset = 0', 'int|false', '正则匹配一次'],
  ['preg_match_all', 'string $pattern, string $subject, array &$matches = null, int $flags = 0, int $offset = 0', 'int|false', '正则全局匹配'],
  ['preg_replace', 'string|array $pattern, string|array $replacement, string|array $subject, int $limit = -1, int &$count = null', 'string|array|null', '正则搜索并替换'],
  ['preg_split', 'string $pattern, string $subject, int $limit = -1, int $flags = 0', 'array|false', '用正则分割字符串'],
  ['preg_quote', 'string $str, ?string $delimiter = null', 'string', '转义正则表达式特殊字符'],
  ['var_dump', 'mixed $value, mixed ...$values', 'void', '打印变量的类型和值（调试）'],
  ['print_r', 'mixed $value, bool $return = false', 'string|bool', '以易读格式打印变量（调试）'],
  ['var_export', 'mixed $value, bool $return = false', 'string|null', '输出合法的 PHP 代码表示'],
  ['serialize', 'mixed $value', 'string', '把值序列化成字符串'],
  ['unserialize', 'string $data, array $options = []', 'mixed', '把序列化字符串还原成 PHP 值'],
  ['gettype', 'mixed $value', 'string', '返回变量的类型名'],
  ['function_exists', 'string $function', 'bool', '判断函数是否已定义'],
  ['class_exists', 'string $class, bool $autoload = true', 'bool', '判断类是否已定义'],
  ['method_exists', 'object|string $object_or_class, string $method', 'bool', '判断类或对象是否有某方法'],
  ['call_user_func', 'callable $callback, mixed ...$args', 'mixed', '调用回调函数'],
  ['call_user_func_array', 'callable $callback, array $args', 'mixed', '用参数数组调用回调函数'],
  ['define', 'string $constant_name, mixed $value, bool $case_insensitive = false', 'bool', '定义常量'],
  ['defined', 'string $constant_name', 'bool', '判断常量是否已定义'],
  ['error_log', 'string $message, int $message_type = 0, ?string $destination = null, ?string $additional_headers = null', 'bool', '把错误信息写入日志'],
  ['ini_set', 'string $option, string|int|float|bool|null $value', 'string|false', '设置配置选项（本次请求有效）'],
  ['ini_get', 'string $option', 'string|false', '读取配置选项'],
  ['phpversion', '?string $extension = null', 'string|false', '返回 PHP 版本'],
  ['getenv', 'string $name = null, bool $local_only = false', 'string|array|false', '读取环境变量'],
  ['sleep', 'int $seconds', 'int', '休眠指定秒数'],
  ['usleep', 'int $microseconds', 'void', '休眠指定微秒数'],
  ['exit', 'string|int $status = 0', 'never', '输出信息并终止脚本（die 的别名）'],
  ['die', 'string|int $status = 0', 'never', '输出信息并终止脚本'],
  ['compact', 'array|string $var_name, array|string ...$var_names', 'array', '用变量名创建数组'],
  ['extract', 'array &$array, int $flags = EXTR_OVERWRITE, string $prefix = ""', 'int', '把数组键导入为当前作用域的变量'],
];
const PHP_BUILTIN_MAP = new Map(PHP_BUILTINS.map(([name, params, ret, desc]) => [name.toLowerCase(), { name, params, ret, desc }]));

const PHP_PDO_METHODS = [
  ['prepare', 'string $query, array $options = []', 'PDOStatement|false', '创建预处理语句'],
  ['query', 'string $query', 'PDOStatement|false', '执行 SQL 查询并返回结果集'],
  ['exec', 'string $statement', 'int|false', '执行 SQL 语句并返回受影响行数'],
  ['lastInsertId', '?string $name = null', 'string|false', '返回最后插入行的 ID'],
  ['setAttribute', 'int $attribute, mixed $value', 'bool', '设置 PDO 属性（如 ERRMODE）'],
  ['getAttribute', 'int $attribute', 'mixed', '读取 PDO 属性'],
  ['beginTransaction', '', 'bool', '开启事务'],
  ['commit', '', 'bool', '提交事务'],
  ['rollBack', '', 'bool', '回滚事务'],
  ['inTransaction', '', 'bool', '是否处于事务中'],
  ['quote', 'string $string, int $type = PDO::PARAM_STR', 'string|false', '为 SQL 转义字符串'],
  ['errorInfo', '', 'array', '返回最近的错误信息'],
];
const PHP_PDO_STMT_METHODS = [
  ['execute', '?array $params = null', 'bool', '执行预处理语句'],
  ['fetch', 'int $mode = PDO::FETCH_DEFAULT', 'mixed', '取一行结果'],
  ['fetchAll', 'int $mode = PDO::FETCH_DEFAULT', 'array', '取全部结果行'],
  ['fetchColumn', 'int $column = 0', 'mixed', '取一行的某一列'],
  ['fetchObject', '?string $class = "stdClass", array $constructorArgs = []', 'object|false', '取一行作为对象'],
  ['bindParam', 'int|string $param, mixed &$var, int $type = PDO::PARAM_STR, int $maxLength = 0, mixed $options = null', 'bool', '绑定变量到占位符'],
  ['bindValue', 'int|string $param, mixed $value, int $type = PDO::PARAM_STR', 'bool', '绑定值到占位符'],
  ['rowCount', '', 'int', '返回受影响行数'],
  ['columnCount', '', 'int', '返回结果列数'],
  ['closeCursor', '', 'bool', '关闭游标'],
  ['errorInfo', '', 'array', '返回语句的错误信息'],
];

const PHP_SNIPPETS = [
  ['foreach', 'foreach (\\$${1:items} as \\$${2:key} => \\$${3:value}) {\n\t$0\n}', 'foreach 遍历数组'],
  ['if', 'if (${1:condition}) {\n\t$0\n}', 'if 条件语句'],
  ['ifelse', 'if (${1:condition}) {\n\t$0\n} else {\n\t\n}', 'if / else'],
  ['function', 'function ${1:name}(\\$${2:arg}) {\n\t$0\n}', '函数定义'],
  ['class', 'class ${1:Name}\n{\n\t$0\n}', '类定义'],
  ['try', 'try {\n\t$0\n} catch (Throwable \\$e) {\n\t\n}', 'try / catch'],
  ['switch', 'switch (${1:value}) {\n\tcase ${2:case}:\n\t\t$0\n\t\tbreak;\n\tdefault:\n\t\tbreak;\n}', 'switch 分支'],
  ['pdo', '\\$pdo = new PDO(\'pgsql:memory://\');\n\\$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);\n$0', '创建 PDO 连接（WebNeo 内置 pgsql/PGlite 驱动）'],
  ['prepare', '\\$stmt = \\$pdo->prepare(\'SELECT * FROM ${1:table} WHERE ${2:id} = ?\');\n\\$stmt->execute([${3:\\$id}]);\n\\$rows = \\$stmt->fetchAll(PDO::FETCH_ASSOC);\n$0', 'PDO 预处理查询'],
  ['session', 'session_start();\n\\$_SESSION[\'${1:user}\'] = ${2:\\$value};\n$0', '开启会话并写入 $_SESSION'],
  ['php', '<?php\n\n$0', 'PHP 代码块'],
];

/** 从当前 PHP 源码里提取简单符号：变量、函数、方法、类、常量、属性。 */
function phpSymbols(content) {
  const text = String(content || '');
  const vars = new Map();
  const varRe = /\$[A-Za-z_]\w*/g;
  let m;
  while ((m = varRe.exec(text))) {
    const name = m[0];
    if (PHP_SUPERGLOBAL_MAP[name] || name === '$this') continue;
    vars.set(name, (vars.get(name) || 0) + 1);
  }
  const funcs = [];
  const fnRe = /\bfunction\s+&?\s*([A-Za-z_]\w*)\s*\(([^)]*)\)(?:\s*:\s*([?\w\\|]+))?/g;
  while ((m = fnRe.exec(text))) {
    const before = text.slice(0, m.index);
    const isMethod = /\b(class|trait|interface|enum)\b[^{]*\{[^}]*$/s.test(before);
    const mods = before.slice(Math.max(0, before.lastIndexOf('\n') - 80), before.lastIndexOf('\n'));
    const visibility = /\bpublic\b/.test(mods) ? 'public' : /\bprotected\b/.test(mods) ? 'protected' : /\bprivate\b/.test(mods) ? 'private' : '';
    funcs.push({ name: m[1], params: (m[2] || '').trim(), returns: (m[3] || '').trim(), isMethod, visibility, index: m.index, doc: phpDocBefore(text, m.index) });
  }
  const classes = [];
  const clsRe = /\b(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)(?:\s+extends\s+([A-Za-z_\\][\w\\]*))?(?:\s+implements\s+([^{]+))?/g;
  while ((m = clsRe.exec(text))) {
    classes.push({ name: m[1], kind: 'class', doc: phpDocBefore(text, m.index), index: m.index });
  }
  const consts = [];
  const constRe = /\bconst\s+([A-Z_][A-Z0-9_]*)\s*=/g;
  while ((m = constRe.exec(text))) consts.push({ name: m[1], index: m.index });
  const defRe = /\bdefine\s*\(\s*['"]([A-Za-z_]\w*)['"]/g;
  while ((m = defRe.exec(text))) consts.push({ name: m[1], index: m.index });
  const props = new Set();
  const propRe = /\b(?:public|protected|private|var)\s+(?:static\s+)?(?:\??[A-Za-z_\\][\w\\|]*\s+)?\$([A-Za-z_]\w*)/g;
  while ((m = propRe.exec(text))) props.add('$' + m[1]);
  const thisPropRe = /\$this->([A-Za-z_]\w*)/g;
  while ((m = thisPropRe.exec(text))) props.add('$' + m[1]);
  return { vars, funcs, classes, consts, props };
}

function phpDocBefore(text, index) {
  const before = text.slice(Math.max(0, index - 1200), index);
  const m = before.match(/\/\*\*([\s\S]*?)\*\/\s*$/);
  if (!m) return '';
  return m[1].split('\n').map((l) => l.replace(/^\s*\*\s?/, '').replace(/\s+$/, '')).filter((l) => l && !/^@(?:param|return|var|throws)\b.*$/i.test(l)).join('\n').trim();
}

function phpFuncSignature(fn) {
  const head = 'function ' + fn.name + '(' + fn.params + ')';
  return fn.returns ? head + ': ' + fn.returns : head;
}

function phpDocMarkdown(sig, desc) {
  const code = '```php\n' + sig + '\n```';
  return desc ? code + '\n\n' + desc : code;
}

function splitPhpParams(params) {
  const out = [];
  let depth = 0, cur = '', quote = '';
  for (let i = 0; i < params.length; i++) {
    const c = params[i];
    if (quote) { cur += c; if (c === quote && params[i - 1] !== '\\') quote = ''; continue; }
    if (c === "'" || c === '"') { quote = c; cur += c; continue; }
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (c === ',' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function registerPhpIntellisense() {
  const m = state.monaco;
  if (!m || phpIntellisenseRegistered) return;
  phpIntellisenseRegistered = true;
  registerPhpLanguageShell();
  const L = m.languages || {};
  const K = L.CompletionItemKind || {};
  const SNIP = L.CompletionItemInsertTextRules?.InsertAsSnippet;

  /* ---------- 补全 ---------- */
  try {
    L.registerCompletionItemProvider('php', {
      triggerCharacters: ['$', '>', ':', '\\'],
      provideCompletionItems(model, position) {
        const content = model.getValue();
        const syms = phpSymbols(content);
        const lineText = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
        const word = model.getWordUntilPosition(position);
        const lineBeforeWord = model.getLineContent(position.lineNumber);
        const charBeforeWord = word.startColumn > 1 ? lineBeforeWord[word.startColumn - 2] : '';
        const dollarActive = charBeforeWord === '$';
        let startColumn = word.startColumn;
        if (dollarActive) startColumn -= 1;
        const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn, endColumn: word.endColumn };
        const suggestions = [];
        const seen = new Set();
        const add = (label, kind, insertText, opts = {}) => {
          const key = String(label).toLowerCase();
          if (seen.has(key)) return;
          seen.add(key);
          const item = {
            label,
            kind: kind ?? K.Text ?? 1,
            insertText: insertText != null ? insertText : label,
            range,
            sortText: (opts.sortText || '5') + label,
          };
          if (opts.detail) item.detail = opts.detail;
          if (opts.documentation) item.documentation = { value: String(opts.documentation) };
          if (opts.snippet && SNIP != null) item.insertTextRules = SNIP;
          if (opts.filterText) item.filterText = opts.filterText;
          suggestions.push(item);
        };

        const memberAccess = /(\?->|->)\s*[A-Za-z_]*\w*$/.test(lineText);
        const staticAccess = /::\s*[A-Za-z_]*\w*$/.test(lineText);

        if (memberAccess) {
          const pdoCtx = /PDO/i.test(content) || /\$pdo\b/i.test(content) || /\$stmt\b/i.test(content) || /\$sth\b/i.test(content);
          for (const fn of syms.funcs) {
            if (!fn.isMethod) continue;
            add(fn.name, K.Method ?? 2, fn.name, { detail: '(' + fn.params + ')' + (fn.returns ? ': ' + fn.returns : ''), documentation: fn.doc || undefined, sortText: '2' });
          }
          for (const prop of syms.props) add(prop, K.Property ?? 10, prop.slice(1), { detail: '$this->' + prop.slice(1), sortText: '3' });
          if (pdoCtx) {
            for (const [name, params, ret, desc] of [...PHP_PDO_METHODS, ...PHP_PDO_STMT_METHODS]) {
              add(name, K.Method ?? 2, name, { detail: '(' + params + '): ' + ret, documentation: phpDocMarkdown('function ' + name + '(' + params + '): ' + ret, desc), sortText: '1' });
            }
          }
          return { suggestions };
        }

        if (staticAccess) {
          if (/\bPDO::\s*\w*$/.test(lineText) || /new\s+PDO\b/.test(content)) {
            for (const c of ['FETCH_ASSOC', 'FETCH_NUM', 'FETCH_OBJ', 'FETCH_BOTH', 'FETCH_DEFAULT', 'ATTR_ERRMODE', 'ATTR_DEFAULT_FETCH_MODE', 'ERRMODE_EXCEPTION', 'ERRMODE_SILENT', 'PARAM_STR', 'PARAM_INT', 'PARAM_BOOL', 'PARAM_NULL']) {
              add('PDO::' + c, K.Constant ?? 21, 'PDO::' + c, { detail: 'PDO 常量', sortText: '1' });
            }
          }
          for (const kw of ['self', 'parent', 'static', '__CLASS__', '__METHOD__', '__FUNCTION__']) {
            add(kw, K.Keyword ?? 18, kw, { detail: 'PHP 关键字', sortText: '2' });
          }
          return { suggestions };
        }

        if (dollarActive) {
          add('$this', K.Variable ?? 6, '$this', { detail: '当前对象实例', sortText: '1' });
          for (const [name, type, desc] of PHP_SUPERGLOBALS) {
            add(name, K.Variable ?? 6, name, { detail: type + ' · 超全局变量', documentation: desc, sortText: '2' });
          }
          for (const [name, count] of syms.vars) {
            add(name, K.Variable ?? 6, name, { detail: '当前文件变量 · 出现 ' + count + ' 次', sortText: '3' });
          }
          return { suggestions };
        }

        // 普通上下文：关键字 + 内置函数 + 当前文件符号 + 片段
        for (const kw of Object.keys(PHP_KEYWORDS)) {
          add(kw, K.Keyword ?? 18, kw, { detail: 'PHP 关键字', documentation: PHP_KEYWORDS[kw] ? '`' + kw + '` — ' + PHP_KEYWORDS[kw] : undefined, sortText: '3' });
        }
        for (const kw of ['self', 'parent', '__CLASS__', '__METHOD__', '__FUNCTION__', '__DIR__', '__FILE__', '__LINE__', '__NAMESPACE__']) {
          add(kw, K.Keyword ?? 18, kw, { detail: 'PHP 魔术常量 / 关键字', sortText: '3' });
        }
        for (const [name, params, ret, desc] of PHP_BUILTINS) {
          add(name, K.Function ?? 3, name, { detail: '(' + params + '): ' + ret, documentation: phpDocMarkdown('function ' + name + '(' + params + '): ' + ret, desc), sortText: '2' });
        }
        for (const fn of syms.funcs) {
          if (fn.isMethod) continue;
          add(fn.name, K.Function ?? 3, fn.name, { detail: '(' + fn.params + ')' + (fn.returns ? ': ' + fn.returns : ''), documentation: fn.doc || '当前文件定义的函数', sortText: '1' });
        }
        for (const cls of syms.classes) {
          add(cls.name, K.Class ?? 5, cls.name, { detail: 'class · 当前文件', documentation: cls.doc || undefined, sortText: '1' });
        }
        for (const c of syms.consts) {
          add(c.name, K.Constant ?? 21, c.name, { detail: '常量 · 当前文件', sortText: '2' });
        }
        if (/PDO/i.test(content)) {
          add('PDO', K.Class ?? 5, 'PDO', { detail: 'class · PHP 数据对象', documentation: 'PDO — 数据库访问抽象层。WebNeo 内置运行时通过 `pgsql:` 驱动连接 PGlite（`pgsql:idb://库名` 持久化、`pgsql:memory://` 内存库）。', sortText: '1' });
        }
        for (const [name, type, desc] of PHP_SUPERGLOBALS) {
          add(name, K.Variable ?? 6, name, { detail: type + ' · 超全局变量', documentation: desc, sortText: '2' });
        }
        for (const [prefix, body, desc] of PHP_SNIPPETS) {
          add(prefix, K.Snippet ?? 15, body, { detail: '片段 · ' + desc, documentation: desc, snippet: true, sortText: '4' });
        }
        return { suggestions };
      },
    });
  } catch (e) { console.warn('[WebNeo LSP] 注册 PHP 补全失败', e); }

  /* ---------- 悬停 ---------- */
  try {
    L.registerHoverProvider('php', {
      provideHover(model, position) {
        const wi = model.getWordAtPosition(position);
        if (!wi) return null;
        const content = model.getValue();
        const lineText = model.getLineContent(position.lineNumber);
        const prevChar = wi.startColumn > 1 ? lineText[wi.startColumn - 2] : '';
        const isVar = prevChar === '$' && wi.word !== '';
        const word = wi.word;
        const range = {
          startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
          startColumn: isVar ? wi.startColumn - 1 : wi.startColumn, endColumn: wi.endColumn,
        };
        if (isVar) {
          const vname = '$' + word;
          if (vname === '$this') return { range, contents: [{ value: '`$this` — 当前对象实例' }] };
          const sg = PHP_SUPERGLOBAL_MAP[vname];
          if (sg) return { range, contents: [{ value: phpDocMarkdown(vname + ': ' + sg.type, '超全局变量 · ' + sg.desc) }] };
          const syms = phpSymbols(content);
          const count = syms.vars.get(vname) || 0;
          if (!count) return null;
          return { range, contents: [{ value: '`' + vname + '` — 当前文件变量（出现 ' + count + ' 次）' }] };
        }
        const lower = word.toLowerCase();
        if (['true', 'false', 'null'].includes(lower)) {
          return { range, contents: [{ value: '`' + lower + '` — ' + (lower === 'null' ? '空值' : '布尔字面量') }] };
        }
        const builtin = PHP_BUILTIN_MAP.get(lower);
        if (builtin) {
          return { range, contents: [{ value: phpDocMarkdown('function ' + builtin.name + '(' + builtin.params + '): ' + builtin.ret, builtin.desc) }] };
        }
        const syms = phpSymbols(content);
        const fn = syms.funcs.find((f) => f.name === word);
        if (fn) return { range, contents: [{ value: phpDocMarkdown(phpFuncSignature(fn), fn.doc || (fn.isMethod ? '当前文件定义的方法' : '当前文件定义的函数')) }] };
        const cls = syms.classes.find((c) => c.name === word);
        if (cls) return { range, contents: [{ value: phpDocMarkdown('class ' + cls.name, cls.doc || '当前文件定义的类') }] };
        if (word === 'PDO') return { range, contents: [{ value: phpDocMarkdown('class PDO', 'PHP 数据对象。WebNeo 内置运行时通过 `pgsql:` 驱动连接 PGlite。') }] };
        if (word === 'PDOStatement') return { range, contents: [{ value: phpDocMarkdown('class PDOStatement', 'PDO 预处理语句对象：execute / fetch / fetchAll / bindValue …') }] };
        if (PHP_SUPERGLOBAL_MAP['$' + word]) {
          const sg = PHP_SUPERGLOBAL_MAP['$' + word];
          return { range, contents: [{ value: phpDocMarkdown('$' + word + ': ' + sg.type, '超全局变量 · ' + sg.desc) }] };
        }
        if (Object.prototype.hasOwnProperty.call(PHP_KEYWORDS, word)) {
          return { range, contents: [{ value: '`' + word + '` — ' + PHP_KEYWORDS[word] }] };
        }
        return null;
      },
    });
  } catch (e) { console.warn('[WebNeo LSP] 注册 PHP 悬停失败', e); }

  /* ---------- 签名帮助 ---------- */
  try {
    L.registerSignatureHelpProvider('php', {
      signatureHelpTriggerCharacters: ['(', ','],
      signatureHelpRetriggerCharacters: [','],
      provideSignatureHelp(model, position) {
        const content = model.getValue();
        const offset = model.getOffsetAt(position);
        // 向前找最近的、未闭合的 (
        let depth = 0, paren = -1;
        for (let i = offset - 1; i >= 0; i--) {
          const c = content[i];
          if (c === ')') depth++;
          else if (c === '(') {
            if (depth === 0) { paren = i; break; }
            depth--;
          }
        }
        if (paren < 0) return null;
        let j = paren;
        while (j > 0 && /[ \t]/.test(content[j - 1])) j--;
        const nameEnd = j;
        while (j > 0 && /[A-Za-z0-9_\\]/.test(content[j - 1])) j--;
        const name = content.slice(j, nameEnd).replace(/^.*\\/, '');
        if (!name) return null;
        if (j > 0 && content[j - 1] === '$') return null; // 形如 $fn(...) 的变量调用：暂不猜
        // 统计当前参数序号（顶层逗号数）
        let depth2 = 0, commas = 0;
        for (let k = paren + 1; k < offset; k++) {
          const c = content[k];
          if (c === '(' || c === '[' || c === '{') depth2++;
          else if (c === ')' || c === ']' || c === '}') depth2--;
          else if (c === ',' && depth2 === 0) commas++;
        }
        let info = null;
        const builtin = PHP_BUILTIN_MAP.get(name.toLowerCase());
        if (builtin) {
          info = { label: 'function ' + builtin.name + '(' + builtin.params + '): ' + builtin.ret, params: builtin.params, desc: builtin.desc };
        } else {
          const syms = phpSymbols(content);
          const fn = syms.funcs.find((f) => f.name === name);
          if (fn) info = { label: phpFuncSignature(fn), params: fn.params, desc: fn.doc || '' };
        }
        if (!info) return null;
        const paramList = splitPhpParams(info.params);
        const parameters = paramList.map((p) => ({ label: p, documentation: '' }));
        const activeParameter = paramList.length ? Math.min(commas, paramList.length - 1) : 0;
        return {
          value: {
            signatures: [{
              label: info.label,
              documentation: info.desc || '',
              parameters,
              activeParameter,
            }],
            activeSignature: 0,
            activeParameter,
          },
          dispose() {},
        };
      },
    });
  } catch (e) { console.warn('[WebNeo LSP] 注册 PHP 签名帮助失败', e); }
}

/* ==========================================================================
   插件侧 LSP 对接（ctx.lsp.interface）
   插件可以：
     1) 读：查语言服务状态、整项目/单文件问题、订阅诊断变化、按文件激活服务、格式化；
     2) 写：给 HTML / CSS / JavaScript / TypeScript / JSON / PHP 挂自己的 provider
        （补全、悬停、诊断），和内置语言服务并行生效，随插件停用自动卸载。
   ========================================================================== */

export const LSP_LANGUAGES = ['html', 'css', 'javascript', 'typescript', 'json', 'php'];
const LANG_ALIAS = { js: 'javascript', jsx: 'javascript', mjs: 'javascript', ts: 'typescript', htm: 'html', jsonc: 'json', webmanifest: 'json', phtml: 'php', inc: 'php' };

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
  const path = pathOfUri(model.uri);
  const isPhp = !!path && fileLang(path) === 'php';
  try {
    model.onDidChangeContent(() => {
      if (isPhp) schedulePhpLint(model);
      schedulePluginDiagnostics(model);
    });
  } catch { /* */ }
  if (isPhp) schedulePhpLint(model);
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

async function runPluginDiagnostics(model) {
  const m = state.monaco;
  if (!m || !model) return;
  let path = null;
  try { path = pathOfUri(model.uri); } catch { path = null; }
  if (!path) return;
  const language = normLang(fileLang(path));
  const content = model.getValue();
  for (const prov of providersFor(language, 'provideDiagnostics')) {
    if (!providers.has(prov)) continue;           // disposed while awaiting
    let list = [];
    try {
      // 插件 provider 在沙箱 iframe 里运行：统一用 await，兼容同步返回与 Promise（RPC）
      list = (await prov.provideDiagnostics({ path, content, language })) || [];
    } catch (e) {
      console.warn(`[WebNeo LSP] 插件 provider "${prov.owner}/${prov.id}" 诊断出错`, e);
      list = [];
    }
    if (!providers.has(prov)) continue;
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
        async provideCompletionItems(model, position) {
          const path = pathOfUri(model.uri);
          if (!path) return { suggestions: [] };
          const word = model.getWordUntilPosition(position);
          const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
          let items = [];
          try {
            items = (await prov.provideCompletionItems({
              path, content: model.getValue(), language: prov.language,
              line: position.lineNumber, column: position.column,
              offset: model.getOffsetAt(position), word: word.word || '',
            })) || [];
          } catch (e) { console.warn(`[WebNeo LSP] 插件 provider "${prov.owner}/${prov.id}" 补全出错`, e); items = []; }
          if (!providers.has(prov)) return { suggestions: [] };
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
        async provideHover(model, position) {
          const path = pathOfUri(model.uri);
          if (!path) return null;
          const wordInfo = model.getWordAtPosition(position);
          let res = null;
          try {
            res = await prov.provideHover({ path, content: model.getValue(), language: prov.language, line: position.lineNumber, column: position.column, word: wordInfo?.word || '' });
          } catch (e) { console.warn(`[WebNeo LSP] 插件 provider "${prov.owner}/${prov.id}" 悬停出错`, e); return null; }
          if (!providers.has(prov)) return null;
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
 * @param {string} language html | css | javascript | typescript | json | php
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
  /** 当前已激活的内置语言服务（html / css / ts / json / php） */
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
      php: ['completion', 'hover', 'diagnostics', 'signatureHelp', 'presets'],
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
