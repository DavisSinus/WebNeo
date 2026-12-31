// WebNeo · local Monaco editor host (AMD build under vendor/monaco/vs, no CDN)
import { fileLang } from './ui.js';
import { attachMobileCursor } from './mobile-cursor.js';
import { db } from './store.js';

const DARK_THEME = 'webneo-dark';
const LIGHT_THEME = 'webneo-light';
export const BUILTIN_THEMES = [
  { id: 'auto', name: '跟随应用明暗（WebNeo 默认）' },
  { id: 'vs-dark', name: 'VS Dark' },
  { id: 'vs', name: 'VS Light' },
  { id: 'hc-black', name: '高对比黑' },
  { id: 'hc-light', name: '高对比浅' },
];

/* ------------------------------ 编辑器主题 → 源码预览配色 ------------------------------ */

const SAFE_THEME_COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\([\d.,\s%]+\)|hsla?\([\d.,\s%deg]+\)|transparent)$/;

function safeThemeColor(v, fallback) {
  const s = String(v || '').trim();
  return SAFE_THEME_COLOR.test(s) ? s : fallback;
}

function hexToRgb(hex) {
  let h = String(hex || '').trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (h.length < 6 || !/^[0-9a-f]{6}$/i.test(h.slice(0, 6))) return null;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function isDarkHex(hex, fallback) {
  const rgb = hexToRgb(hex);
  if (!rgb) return fallback;
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) < 128;
}

function mixHex(a, b, t) {
  const ca = hexToRgb(a), cb = hexToRgb(b);
  if (!ca || !cb) return a || b || '#808080';
  const c = ca.map((v, i) => Math.round(v + (cb[i] - v) * t));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}

const PREVIEW_THEME_PALETTES = {
  webneoDark: {
    background: '#0a1a2b', foreground: '#dbe6f5', border: '#2c4762',
    tokens: { comment: '#7088a6', string: '#a5e075', keyword: '#79b8ff', number: '#ff9e7a', attr: '#ffd27a', literal: '#5cd1ff' },
    styles: { comment: 'italic', attr: 'normal' },
  },
  webneoLight: {
    background: '#fcfdff', foreground: '#16283d', border: '#d5e0ee',
    tokens: { comment: '#7c8fa5', string: '#15803d', keyword: '#0b57d0', number: '#b45309', attr: '#64748b', literal: '#0369a1' },
    styles: { comment: 'italic', attr: 'italic' },
  },
  vsDark: {
    background: '#1e1e1e', foreground: '#d4d4d4', border: '#3c3c3c',
    tokens: { comment: '#6a9955', string: '#ce9178', keyword: '#569cd6', number: '#b5cea8', attr: '#9cdcfe', literal: '#569cd6' },
    styles: { comment: 'italic', attr: 'normal' },
  },
  vsLight: {
    background: '#ffffff', foreground: '#000000', border: '#d4d4d4',
    tokens: { comment: '#008000', string: '#a31515', keyword: '#0000ff', number: '#098658', attr: '#e50000', literal: '#0000ff' },
    styles: { comment: 'italic', attr: 'normal' },
  },
  hcBlack: {
    background: '#000000', foreground: '#ffffff', border: '#6fc3df',
    tokens: { comment: '#7ca668', string: '#ce9178', keyword: '#569cd6', number: '#b5cea8', attr: '#9cdcfe', literal: '#569cd6' },
    styles: { comment: 'italic', attr: 'normal' },
  },
  hcLight: {
    background: '#ffffff', foreground: '#292929', border: '#292929',
    tokens: { comment: '#515e70', string: '#a31515', keyword: '#0f4a85', number: '#b15c00', attr: '#b15c00', literal: '#0f4a85' },
    styles: { comment: 'italic', attr: 'normal' },
  },
};

function clonePalette(p) {
  return {
    background: p.background, foreground: p.foreground, border: p.border,
    tokens: { ...p.tokens }, styles: { ...p.styles },
  };
}

function paletteForBase(base, darkFallback) {
  switch (base) {
    case 'vs-dark': return clonePalette(PREVIEW_THEME_PALETTES.vsDark);
    case 'vs': return clonePalette(PREVIEW_THEME_PALETTES.vsLight);
    case 'hc-black': return clonePalette(PREVIEW_THEME_PALETTES.hcBlack);
    case 'hc-light': return clonePalette(PREVIEW_THEME_PALETTES.hcLight);
    default: return clonePalette(darkFallback ? PREVIEW_THEME_PALETTES.webneoDark : PREVIEW_THEME_PALETTES.webneoLight);
  }
}

/**
 * Resolve the palette used by the plugin-source preview box from the currently selected
 * Monaco highlight theme (including imported custom themes), so the preview matches the editor.
 * Returns { background, foreground, border, tokens:{comment,string,keyword,number,attr,literal}, styles:{comment,attr} }.
 */
export function editorPreviewPalette(themeId = 'auto', customThemes = [], dark = false) {
  let pal;
  if (!themeId || themeId === 'auto') {
    pal = clonePalette(dark ? PREVIEW_THEME_PALETTES.webneoDark : PREVIEW_THEME_PALETTES.webneoLight);
  } else if (MONACO_BUILTINS.has(themeId)) {
    pal = paletteForBase(themeId, dark);
  } else {
    const ct = (Array.isArray(customThemes) ? customThemes : []).find((t) => t && t.id === themeId);
    if (!ct) {
      pal = clonePalette(dark ? PREVIEW_THEME_PALETTES.webneoDark : PREVIEW_THEME_PALETTES.webneoLight);
    } else {
      const colors = ct.colors && typeof ct.colors === 'object' ? ct.colors : {};
      const bg = safeThemeColor(colors['editor.background'], '');
      let base = MONACO_BUILTINS.has(ct.base) ? ct.base : '';
      if (!base) base = bg ? (isDarkHex(bg, true) ? 'vs-dark' : 'vs') : (dark ? 'vs-dark' : 'vs');
      pal = paletteForBase(base, dark);
      if (bg) pal.background = bg;
      const fg = safeThemeColor(colors['editor.foreground'], '');
      if (fg) pal.foreground = fg;
      const borderCol = safeThemeColor(colors['editorWidget.border'], '') || safeThemeColor(colors['focusBorder'], '');
      if (borderCol) pal.border = borderCol;
      else pal.border = mixHex(pal.background, pal.foreground, 0.22);
      // collect rule map (later rules win) and resolve token prefixes like "keyword.control"
      const ruleMap = new Map();
      for (const r of (Array.isArray(ct.rules) ? ct.rules : [])) {
        if (!r || !r.token) continue;
        for (const tok of String(r.token).split(/[,\s]+/).filter(Boolean)) {
          ruleMap.set(tok, r);
        }
      }
      const tokenKeys = [...ruleMap.keys()];
      const findRule = (name) => {
        const exact = ruleMap.get(name);
        if (exact) return exact;
        for (const k of tokenKeys) {
          if (k.startsWith(name + '.')) return ruleMap.get(k);
        }
        return null;
      };
      const applyRule = (key, candidates, styleKey) => {
        for (const name of candidates) {
          const r = findRule(name);
          if (!r) continue;
          const fg = safeThemeColor(r.foreground ? '#' + String(r.foreground).replace(/^#/, '') : '', '');
          if (fg) { pal.tokens[key] = fg; if (styleKey && r.fontStyle !== undefined) pal.styles[styleKey] = r.fontStyle ? String(r.fontStyle).split(/\s+/).filter((x) => ['italic', 'bold', 'underline', 'strikethrough'].includes(x)).join(' ') || 'normal' : 'normal'; return; }
        }
      };
      applyRule('comment', ['comment'], 'comment');
      applyRule('string', ['string', 'attribute.value', 'attribute.value.html']);
      applyRule('keyword', ['keyword', 'tag']);
      applyRule('number', ['number']);
      applyRule('attr', ['attribute.name', 'attribute', 'property'], 'attr');
      applyRule('literal', ['literal', 'constant', 'variable.predefined', 'number', 'keyword']);
    }
  }
  pal.background = safeThemeColor(pal.background, dark ? '#0a1a2b' : '#fcfdff');
  pal.foreground = safeThemeColor(pal.foreground, dark ? '#dbe6f5' : '#16283d');
  pal.border = safeThemeColor(pal.border, mixHex(pal.background, pal.foreground, 0.22));
  return pal;
}
const MONACO_BUILTINS = new Set(['vs', 'vs-dark', 'hc-black', 'hc-light']);
/** 编辑器可选字体；默认使用本地打包的 JetBrains Mono Regular。 */
export const EDITOR_FONTS = [
  {
    id: 'jetbrains-mono', name: 'JetBrains Mono Regular', family: 'JetBrains Mono',
    stack: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, 'Droid Sans Mono', monospace",
  },
  {
    id: 'fira-code', name: 'Fira Code Regular', family: 'Fira Code',
    stack: "'Fira Code', ui-monospace, 'SF Mono', Menlo, Consolas, 'Droid Sans Mono', monospace",
  },
  {
    id: 'source-code-pro', name: 'Source Code Pro Regular', family: 'Source Code Pro',
    stack: "'Source Code Pro', ui-monospace, 'SF Mono', Menlo, Consolas, 'Droid Sans Mono', monospace",
  },
  {
    id: 'system-mono', name: '系统等宽字体', family: '',
    stack: "ui-monospace, 'SF Mono', Menlo, Consolas, 'Droid Sans Mono', monospace",
  },
];
export const DEFAULT_EDITOR_FONT = 'jetbrains-mono';

export function resolveEditorFontId(id) {
  return EDITOR_FONTS.some((f) => f.id === id) ? id : DEFAULT_EDITOR_FONT;
}

export function editorFontStack(id) {
  const f = EDITOR_FONTS.find((x) => x.id === resolveEditorFontId(id)) || EDITOR_FONTS[0];
  return f.stack;
}

/* ---------------------- 自定义导入字体（本机编辑器） ---------------------- */
// 字体元数据保存在 settings.editorFonts（进入设置同步/备份），二进制以 base64 存在 kv 库
// （native: filesDir 下的 kv JSON；浏览器: IndexedDB），避免把几 MB 的字体塞进 settings.json。
export const CUSTOM_FONT_EXTENSIONS = ['ttf', 'otf', 'woff', 'woff2'];
export const MAX_CUSTOM_FONT_BYTES = 16 * 1024 * 1024;
const customFontFaces = new Map();

function customFontFamily(meta) {
  const raw = String((meta && meta.family) || '').replace(/[^A-Za-z0-9_-]/g, '');
  return raw || `WebNeoCustom_${String((meta && meta.id) || 'font').replace(/[^A-Za-z0-9_-]/g, '')}`;
}

function customFontRecordKey(id) { return `font:${id}`; }

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(String(b64 || ''));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** 把 settings.editorFonts 中的自定义字体同步进 EDITOR_FONTS（Monaco 选项与预览都读它）。 */
export function registerCustomEditorFonts(metas) {
  for (let i = EDITOR_FONTS.length - 1; i >= 0; i--) {
    if (EDITOR_FONTS[i].custom) EDITOR_FONTS.splice(i, 1);
  }
  for (const m of Array.isArray(metas) ? metas : []) {
    if (!m || !m.id) continue;
    const family = customFontFamily(m);
    EDITOR_FONTS.push({
      id: m.id,
      name: m.name || m.fileName || '自定义字体',
      family,
      custom: true,
      stack: `'${family}', ui-monospace, 'SF Mono', Menlo, Consolas, 'Droid Sans Mono', monospace`,
    });
  }
}

/** 启动时从 kv 读取字体二进制并注册为 FontFace；某个字体损坏/丢失时跳过它。 */
export async function loadCustomEditorFonts(metas) {
  registerCustomEditorFonts(metas);
  for (const m of Array.isArray(metas) ? metas : []) {
    if (!m || !m.id || customFontFaces.has(m.id)) continue;
    try {
      const rec = await db.get('kv', customFontRecordKey(m.id));
      const payload = rec && typeof rec === 'object' && rec.v !== undefined ? rec.v : rec;
      if (!payload || !payload.base64) continue;
      const bytes = base64ToBytes(payload.base64);
      const face = new FontFace(customFontFamily(m), bytes.buffer, { weight: '400', style: 'normal', display: 'swap' });
      await face.load();
      document.fonts.add(face);
      customFontFaces.set(m.id, face);
    } catch (e) {
      console.warn('[WebNeo] 自定义字体加载失败:', m.id, e);
    }
  }
}

/** 校验并导入一个本地字体文件：先验证能被 FontFace 解析，再落 kv 并返回元数据。 */
export async function importCustomEditorFont(file) {
  if (!file) throw new Error('没有选择字体文件');
  const fileName = String(file.name || 'font');
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  if (!CUSTOM_FONT_EXTENSIONS.includes(ext)) throw new Error('仅支持 TTF / OTF / WOFF / WOFF2 字体文件');
  if (Number(file.size) > MAX_CUSTOM_FONT_BYTES) throw new Error(`字体文件过大（上限 ${Math.round(MAX_CUSTOM_FONT_BYTES / 1024 / 1024)} MB）`);
  if (Number(file.size) < 12) throw new Error('字体文件为空或已损坏');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length) throw new Error('字体文件为空');
  const id = `cf_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const baseName = fileName.replace(/\.[^.]+$/, '').trim() || '自定义字体';
  const family = `WebNeoCustom_${id}`;
  const meta = { id, name: baseName, family, fileName, format: ext, size: bytes.length, addedAt: Date.now() };
  let face;
  try {
    face = new FontFace(family, bytes.buffer.slice(0), { weight: '400', style: 'normal', display: 'swap' });
    await face.load();
  } catch (e) {
    throw new Error('无法解析该字体文件，请确认它是完整的 TTF / OTF / WOFF / WOFF2 字体');
  }
  const base64 = bytesToBase64(bytes);
  try {
    await db.put('kv', { k: customFontRecordKey(id), v: { base64, format: ext, fileName, size: bytes.length } });
  } catch (e) {
    throw new Error('保存字体失败：' + (e && e.message ? e.message : e));
  }
  try { document.fonts.add(face); customFontFaces.set(id, face); } catch { /* 已在 fonts 中 */ }
  return { meta, base64 };
}

/** 删除自定义字体的二进制与内存 FontFace。 */
export async function removeCustomEditorFont(id) {
  const face = customFontFaces.get(id);
  if (face) {
    try { document.fonts.delete(face); } catch { /* ignore */ }
    customFontFaces.delete(id);
  }
  try { await db.delete('kv', customFontRecordKey(id)); } catch { /* ignore */ }
  for (let i = EDITOR_FONTS.length - 1; i >= 0; i--) {
    if (EDITOR_FONTS[i].id === id) EDITOR_FONTS.splice(i, 1);
  }
}

/** 确保 @font-face 已下载并完成排版，再让 Monaco 测量字符宽度。 */
export async function loadEditorFont(id) {
  const f = EDITOR_FONTS.find((x) => x.id === resolveEditorFontId(id));
  if (!f || !f.family || !document.fonts || !document.fonts.load) return;
  try {
    await Promise.race([
      document.fonts.load(`400 12px "${f.family}"`),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
  } catch { /* 字体加载失败时回退到下一字体 */ }
}


/** 解析 minimap 设置：仅 'on' 显示，默认关闭（旧 'auto' 档已移除，按关闭处理）。 */
export function resolveMinimap(mode) {
  return mode === 'on';
}

/** Coarse pointer / touch device (phone, tablet, Android WebView). */
export const IS_TOUCH = typeof window !== 'undefined' &&
  (window.matchMedia?.('(pointer: coarse)').matches ||
    ((navigator.maxTouchPoints || 0) > 0 && window.matchMedia?.('(hover: none)').matches));

function defineThemes(monaco) {
  monaco.editor.defineTheme(DARK_THEME, {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '7088a6', fontStyle: 'italic' },
      { token: 'metatag.content.html', foreground: '7088a6' },
      { token: 'attribute.value.html', foreground: 'a5e075' },
      { token: 'string', foreground: 'a5e075' },
      { token: 'keyword', foreground: '79b8ff' },
      { token: 'number', foreground: 'ff9e7a' },
      { token: 'tag', foreground: 'ff8fa3' },
      { token: 'metatag', foreground: 'ff8fa3' },
      { token: 'attribute.name', foreground: 'ffd27a' },
      { token: 'attribute.value', foreground: 'a5e075' },
      { token: 'delimiter', foreground: '8fa6c2' },
      { token: 'type', foreground: '5cd1ff' },
      { token: 'type.identifier', foreground: '5cd1ff' },
      { token: 'identifier', foreground: 'dbe7f7' },
      { token: 'variable', foreground: 'dbe7f7' },
      { token: 'variable.predefined', foreground: '5cd1ff' },
      { token: 'function', foreground: '82c4ff' },
    ],
    colors: {
      'editor.background': '#0a1a2b',
      'editor.foreground': '#dbe6f5',
      'editor.lineHighlightBackground': '#10263b',
      'editor.selectionBackground': '#1e5c7e90',
      'editor.inactiveSelectionBackground': '#1e5c7e45',
      'editorCursor.foreground': '#8fd0ff',
      'editorLineNumber.foreground': '#4f6d8c',
      'editorLineNumber.activeForeground': '#8fd0ff',
      'editorIndentGuide.background1': '#16304a',
      'editorIndentGuide.activeBackground1': '#2f5a85',
      'editorWhitespace.foreground': '#1b3854',
      'editorBracketMatch.background': '#1e5c7e66',
      'editorBracketMatch.border': '#8fd0ff66',
      'editorWidget.background': '#132739',
      'editorWidget.border': '#2c4762',
      'editorSuggestWidget.background': '#132739',
      'editorSuggestWidget.selectedBackground': '#1e5c7e',
      'editorSuggestWidget.highlightForeground': '#8fd0ff',
      'input.background': '#0d2133',
      'focusBorder': '#4f9dff',
      'scrollbarSlider.background': '#2c476255',
      'scrollbarSlider.hoverBackground': '#2c476288',
      'editorGutter.background': '#0a1a2b',
      'editorOverviewRuler.border': '#00000000',
    },
  });
  monaco.editor.defineTheme(LIGHT_THEME, {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '7c8fa5', fontStyle: 'italic' },
      { token: 'metatag.content.html', foreground: '7c8fa5' },
      { token: 'attribute.value.html', foreground: '15803d' },
      { token: 'string', foreground: '15803d' },
      { token: 'keyword', foreground: '0b57d0' },
      { token: 'number', foreground: 'b45309' },
      { token: 'tag', foreground: '0b57d0' },
      { token: 'metatag', foreground: '0b57d0' },
      { token: 'attribute.name', foreground: '64748b', fontStyle: 'italic' },
      { token: 'attribute.value', foreground: '15803d' },
      { token: 'delimiter', foreground: '5d7289' },
      { token: 'type', foreground: '0369a1' },
      { token: 'variable.predefined', foreground: '0369a1' },
      { token: 'function', foreground: '1d4ed8' },
    ],
    colors: {
      'editor.background': '#fcfdff',
      'editor.foreground': '#16283d',
      'editor.lineHighlightBackground': '#edf4ff',
      'editor.selectionBackground': '#b9d5ff99',
      'editor.inactiveSelectionBackground': '#b9d5ff44',
      'editorCursor.foreground': '#1e8fff',
      'editorLineNumber.foreground': '#94a3b8',
      'editorLineNumber.activeForeground': '#0b6fd6',
      'editorIndentGuide.background1': '#e2eaf5',
      'editorIndentGuide.activeBackground1': '#bcd4f2',
      'editorBracketMatch.background': '#bcd8ff55',
      'editorBracketMatch.border': '#1e8fff88',
      'editorWidget.background': '#ffffff',
      'editorWidget.border': '#d5e0ee',
      'editorSuggestWidget.background': '#ffffff',
      'editorSuggestWidget.selectedBackground': '#dbe8ff',
      'input.background': '#ffffff',
      'focusBorder': '#1e8fff',
      'scrollbarSlider.background': '#9db6d444',
      'scrollbarSlider.hoverBackground': '#9db6d477',
      'editorGutter.background': '#fcfdff',
      'editorOverviewRuler.border': '#00000000',
    },
  });
}

export class EditorHost {
  constructor(hostEl, callbacks = {}) {
    this.hostEl = hostEl;
    this.cb = callbacks;
    this.monaco = null;
    this.editor = null;
    this.models = new Map(); // path -> model
    this.activePath = null;
    this.viewStates = new Map();
    this.dark = true;
    this.fontId = DEFAULT_EDITOR_FONT;
    this.themeId = 'auto';
    this.customThemes = [];
    this.ready = false;
    this._loading = null;
  }

  /** 解析当前应使用的 Monaco 主题 id，并在需要时注册导入的自定义主题。 */
  _resolveThemeId(dark, themeId = this.themeId, customThemes = this.customThemes) {
    const fallback = dark ? DARK_THEME : LIGHT_THEME;
    if (!themeId || themeId === 'auto') return fallback;
    if (MONACO_BUILTINS.has(themeId)) return themeId;
    const ct = (customThemes || []).find((t) => t && t.id === themeId);
    if (!ct || !this.monaco) return fallback;
    // Monaco 主题名只接受小写字母、数字和连字符
    const monacoId = 'webneo-custom-' + String(ct.id).toLowerCase().replace(/[^a-z0-9-]/g, '-');
    try {
      this.monaco.editor.defineTheme(monacoId, {
        base: MONACO_BUILTINS.has(ct.base) ? ct.base : 'vs-dark',
        inherit: ct.inherit !== false,
        rules: Array.isArray(ct.rules) ? ct.rules : [],
        colors: ct.colors && typeof ct.colors === 'object' ? ct.colors : {},
      });
      return monacoId;
    } catch (e) {
      console.warn('[WebNeo] custom editor theme failed:', e);
      return fallback;
    }
  }

  load() {
    if (this._loading) return this._loading;
    this._loading = new Promise((resolve, reject) => {
      try {
        const base = window.__neoBase || new URL('./', location.href).href;
        window.require.config({ paths: { vs: base + 'vendor/monaco/vs' } });
        window.require(['vs/editor/editor.main'], () => {
          try {
            this.monaco = window.monaco;
            defineThemes(this.monaco);
            resolve(this.monaco);
          } catch (e) { reject(e); }
        }, (err) => reject(err || new Error('Monaco load failed')));
      } catch (e) { reject(e); }
    });
    return this._loading;
  }

  async init(options = {}) {
    const monaco = await this.load();
    if (this.editor) return;
    const fontSize = options.fontSize || 12;
    const fontId = resolveEditorFontId(options.fontFamily);
    this.fontId = fontId;
    await loadEditorFont(fontId);
    this.themeId = options.themeId || 'auto';
    this.customThemes = Array.isArray(options.customThemes) ? options.customThemes : [];
    this.editor = monaco.editor.create(this.hostEl, {
      value: '',
      language: 'html',
      theme: this._resolveThemeId(this.dark),
      automaticLayout: true,
      fontFamily: editorFontStack(fontId),
      fontSize,
      lineHeight: Math.round(fontSize * 1.65),
      letterSpacing: 0.1,
      tabSize: options.tabSize || 2,
      insertSpaces: true,
      wordWrap: options.wordWrap === true ? 'on' : 'off',
      wrappingIndent: 'indent',
      minimap: { enabled: resolveMinimap(options.minimap) },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorBlinking: IS_TOUCH ? 'solid' : 'smooth',
      cursorSmoothCaretAnimation: 'on',
      cursorWidth: IS_TOUCH ? 2 : 0,
      cursorSurroundingLines: IS_TOUCH ? 1 : 0,
      selectionHighlight: !IS_TOUCH,
      occurrencesHighlight: IS_TOUCH ? 'off' : 'singleFile',
      hover: { enabled: !IS_TOUCH, delay: 300 },
      links: !IS_TOUCH,
      codeLens: !IS_TOUCH,
      colorDecorators: !IS_TOUCH,
      padding: { top: 10, bottom: 28 },
      renderLineHighlight: 'all',
      lineNumbersMinChars: 3,
      glyphMargin: false,
      folding: false,
      lineDecorationsWidth: 8,
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8, useShadows: false, alwaysConsumeMouseWheel: false },
      fixedOverflowWidgets: true,
      quickSuggestions: { other: true, comments: false, strings: true },
      suggestOnTriggerCharacters: true,
      acceptSuggestionOnEnter: 'on',
      tabCompletion: 'on',
      bracketPairColorization: { enabled: true },
      guides: { bracketPairs: 'active', indentation: true },
      autoClosingBrackets: 'languageDefined',
      autoClosingQuotes: 'languageDefined',
      autoIndent: 'full',
      formatOnPaste: false,
      mouseWheelZoom: false,
      contextmenu: !IS_TOUCH,
      multiCursorModifier: 'alt',
      accessibilitySupport: 'auto',
      ariaLabel: '代码编辑器',
      unicodeHighlight: { ambiguousCharacters: false },
      stickyScroll: { enabled: false },
    });
    this.editor.onDidChangeModelContent(() => {
      const p = this.activePath;
      if (!p) return;
      const model = this.editor.getModel();
      if (!model || model.getAlternativeVersionId() === undefined) return;
      this.cb.onChange?.(p, model.getValue());
    });
    this.editor.onDidChangeCursorPosition((e) => {
      this.cb.onCursor?.({ line: e.position.lineNumber, column: e.position.column });
    });
    this.editor.onDidFocusEditorText(() => this.cb.onFocus?.());
    this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => this.cb.onSaveShortcut?.());
    // Draggable teardrop handle under the caret + quick actions (copy / paste / cut / …)
    if (IS_TOUCH) {
      try { this.mobileCursor = attachMobileCursor(this); } catch (e) { console.warn('[WebNeo] mobile cursor handle failed:', e); }
    }
    this.ready = true;
  }

  /** dark 用于 'auto' 回退主题；themeId / customThemes 决定最终高亮方案。 */
  setTheme(dark, { themeId, customThemes } = {}) {
    this.dark = dark;
    if (themeId !== undefined) this.themeId = themeId || 'auto';
    if (customThemes !== undefined) this.customThemes = Array.isArray(customThemes) ? customThemes : [];
    if (this.monaco) this.monaco.editor.setTheme(this._resolveThemeId(dark, this.themeId, this.customThemes));
  }

  setFontFamily(id) {
    const resolved = resolveEditorFontId(id);
    this.fontId = resolved;
    if (!this.editor) return Promise.resolve();
    const stack = editorFontStack(resolved);
    this.editor.updateOptions({ fontFamily: stack });
    return loadEditorFont(resolved).then(() => {
      if (!this.editor || this.fontId !== resolved) return;
      // Font metrics may have changed once the woff2 finished loading.
      this.editor.updateOptions({ fontFamily: stack });
      try { this.monaco?.editor?.remeasureFonts?.(); } catch { /* older Monaco */ }
      this.editor.layout?.();
    });
  }

  setOptions(opts) {
    if (!this.editor) return;
    if (opts.fontSize) this.editor.updateOptions({ fontSize: opts.fontSize, lineHeight: Math.round(opts.fontSize * 1.65) });
    if (opts.fontFamily !== undefined) this.setFontFamily(opts.fontFamily);
    if (opts.wordWrap !== undefined) this.editor.updateOptions({ wordWrap: opts.wordWrap ? 'on' : 'off' });
    if (opts.tabSize) this.editor.updateOptions({ tabSize: opts.tabSize });
    if (opts.minimap !== undefined) this.editor.updateOptions({ minimap: { enabled: resolveMinimap(opts.minimap) } });
  }

  ensureModel(path, content) {
    let model = this.models.get(path);
    if (!model) {
      const uri = this.monaco.Uri.parse(`inmemory://webneo/${encodeURIComponent(path)}`);
      model = this.monaco.editor.createModel(content, fileLang(path), uri);
      this.models.set(path, model);
    }
    return model;
  }

  getModel(path) { return this.models.get(path); }

  openFile(path, content, { focus = false, force = false } = {}) {
    if (!this.editor) return;
    if (!path) {
      this.activePath = null;
      this.editor.setModel(null);
      return;
    }
    if (this.activePath && this.activePath !== path) {
      const vs = this.editor.saveViewState();
      if (vs) this.viewStates.set(this.activePath, vs);
    }
    const isNew = !this.models.has(path);
    let model = this.ensureModel(path, content);
    if (!isNew && (force || model.getValue() !== content)) {
      if (model.getValue() !== content) {
        model.pushEditOperations([], [{ range: model.getFullModelRange(), text: content }], () => null);
      }
    }
    this.activePath = path;
    this.editor.setModel(model);
    const vs = this.viewStates.get(path);
    if (vs) this.editor.restoreViewState(vs);
    if (focus) this.editor.focus();
  }

  updateContent(path, content) {
    const model = this.models.get(path);
    if (!model) return false;
    if (model.getValue() === content) return false;
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: content }], () => null);
    return true;
  }

  removeModel(path) {
    const model = this.models.get(path);
    if (!model) return;
    this.models.delete(path);
    this.viewStates.delete(path);
    if (this.activePath === path) {
      this.activePath = null;
      this.editor?.setModel(null);
    }
    try { model.dispose(); } catch { /* */ }
  }

  renameModel(oldPath, newPath, content) {
    this.removeModel(oldPath);
    if (this.activePath === oldPath) {
      this.activePath = null;
      this.openFile(newPath, content);
    }
  }

  getValue() { return this.editor?.getModel()?.getValue() ?? ''; }

  /** Dispose every model (used when switching projects). */
  reset() {
    if (this.activePath) {
      try { const vs = this.editor?.saveViewState(); if (vs) this.viewStates.set(this.activePath, vs); } catch { /* */ }
    }
    for (const m of this.models.values()) { try { m.dispose(); } catch { /* */ } }
    this.models.clear();
    this.viewStates.clear();
    this.activePath = null;
    try { this.editor?.setModel(null); } catch { /* */ }
  }

  insertText(text) {
    if (!this.editor) return;
    const sel = this.editor.getSelection();
    this.editor.executeEdits('webneo', [{ range: sel, text, forceMoveMarkers: true }]);
    this.editor.focus();
  }

  getSelectedText() {
    const model = this.editor?.getModel();
    const sel = this.editor?.getSelection();
    if (!model || !sel) return '';
    try { return model.getValueInRange(sel); } catch { return ''; }
  }

  getCurrentLineNumber() {
    return this.editor?.getPosition()?.lineNumber || 1;
  }

  getCurrentLineText() {
    const model = this.editor?.getModel();
    const line = this.editor?.getPosition()?.lineNumber;
    if (!model || !line) return '';
    try { return model.getLineContent(line); } catch { return ''; }
  }

  /** Current selection line range; when selection ends at column 1 of a later line, that trailing line is excluded. */
  _selectedLineRange() {
    const model = this.editor?.getModel();
    const sel = this.editor?.getSelection();
    if (!model || !sel) return null;
    let startLine = sel.startLineNumber;
    let endLine = sel.endLineNumber;
    if (sel.endColumn === 1 && endLine > startLine) endLine -= 1;
    startLine = Math.max(1, Math.min(model.getLineCount(), startLine));
    endLine = Math.max(startLine, Math.min(model.getLineCount(), endLine));
    return { model, startLine, endLine };
  }

  /** Delete whole selected/current line(s), including line breaks. */
  deleteSelectedLines() {
    const info = this._selectedLineRange();
    if (!info || !this.editor) return false;
    const { model, startLine, endLine } = info;
    const lastLine = model.getLineCount();
    try {
      if (startLine === 1 && endLine >= lastLine) {
        this.editor.executeEdits('webneo', [{ range: model.getFullModelRange(), text: '', forceMoveMarkers: true }]);
        this.editor.setPosition({ lineNumber: 1, column: 1 });
      } else if (endLine < lastLine) {
        const sOff = model.getOffsetAt({ lineNumber: startLine, column: 1 });
        const eOff = model.getOffsetAt({ lineNumber: endLine + 1, column: 1 });
        const p0 = model.getPositionAt(sOff);
        const p1 = model.getPositionAt(eOff);
        this.editor.executeEdits('webneo', [{ range: new this.monaco.Range(p0.lineNumber, p0.column, p1.lineNumber, p1.column), text: '', forceMoveMarkers: true }]);
        const next = Math.min(startLine, model.getLineCount());
        this.editor.setPosition({ lineNumber: next, column: 1 });
      } else {
        // Deleting the tail of the file: remove the preceding newline plus all selected lines.
        const prevLine = startLine - 1;
        const sOff = model.getOffsetAt({ lineNumber: prevLine, column: model.getLineMaxColumn(prevLine) });
        const p0 = model.getPositionAt(sOff);
        const p1 = model.getPositionAt(model.getValueLength());
        this.editor.executeEdits('webneo', [{ range: new this.monaco.Range(p0.lineNumber, p0.column, p1.lineNumber, p1.column), text: '', forceMoveMarkers: true }]);
        const last = model.getLineCount();
        this.editor.setPosition({ lineNumber: last, column: model.getLineMaxColumn(last) });
      }
      this.editor.revealPositionInCenterIfOutsideViewport(this.editor.getPosition());
      this.editor.focus();
      return true;
    } catch { return false; }
  }

  /** Clear the content of selected/current line(s), keeping the empty lines. */
  clearSelectedLines() {
    const info = this._selectedLineRange();
    if (!info || !this.editor) return false;
    const { model, startLine, endLine } = info;
    try {
      const edits = [];
      for (let line = startLine; line <= endLine; line++) {
        const maxCol = model.getLineMaxColumn(line);
        if (maxCol > 1) edits.push({ range: new this.monaco.Range(line, 1, line, maxCol), text: '' });
      }
      if (edits.length) this.editor.executeEdits('webneo', edits);
      this.editor.setPosition({ lineNumber: startLine, column: 1 });
      this.editor.revealLineInCenterIfOutsideViewport(startLine);
      this.editor.focus();
      return true;
    } catch { return false; }
  }

  /** Insert clipboard text as new line(s) directly below the current line. */
  insertLineBelow(text) {
    const model = this.editor?.getModel();
    const pos = this.editor?.getPosition();
    if (!model || !pos) return false;
    const clean = String(text ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
    if (!clean) return false;
    try {
      const line = pos.lineNumber;
      const maxCol = model.getLineMaxColumn(line);
      this.editor.executeEdits('webneo', [{
        range: new this.monaco.Range(line, maxCol, line, maxCol),
        text: `\n${clean}`,
        forceMoveMarkers: true,
      }]);
      const newLine = Math.min(model.getLineCount(), line + 1);
      this.editor.setPosition({ lineNumber: newLine, column: 1 });
      this.editor.revealLineInCenterIfOutsideViewport(newLine);
      this.editor.focus();
      return true;
    } catch { return false; }
  }

  insertAt(text, index) {
    if (!this.editor) return;
    const model = this.editor.getModel();
    if (!model) return;
    const pos = model.getPositionAt(Math.max(0, Math.min(index, model.getValueLength())));
    this.editor.executeEdits('webneo', [{ range: new this.monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column), text, forceMoveMarkers: true }]);
    this.editor.revealPositionInCenterIfOutsideViewport(pos);
    this.editor.focus();
  }

  revealLine(line) {
    if (!this.editor) return;
    this.editor.revealLineInCenter(line);
    this.editor.setPosition({ lineNumber: line, column: 1 });
    this.editor.focus();
  }

  format() {
    if (!this.editor) return Promise.resolve(false);
    const action = this.editor.getAction('editor.action.formatDocument');
    if (!action || !action.isSupported()) return Promise.resolve(false);
    return action.run().then(() => true).catch(() => false);
  }

  /** 跳到某一行（问题清单点条目时用） */
  reveal(lineNumber = 1, column = 1) {
    if (!this.editor) return;
    try {
      this.editor.setPosition({ lineNumber, column });
      this.editor.revealPositionInCenter({ lineNumber, column });
      this.editor.focus();
    } catch { /* */ }
  }

  undo() { this.editor?.trigger('webneo', 'undo', null); }
  redo() { this.editor?.trigger('webneo', 'redo', null); }
  find() { this.editor?.trigger('webneo', 'actions.find', null); }
  focus() { this.editor?.focus(); }
  layout() { this.editor?.layout(); }
}