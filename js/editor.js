// WebNeo · local Monaco editor host (AMD build under vendor/monaco/vs, no CDN)
import { fileLang } from './ui.js';
import { attachMobileCursor } from './mobile-cursor.js';

const DARK_THEME = 'webneo-dark';
const LIGHT_THEME = 'webneo-light';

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
    this.ready = false;
    this._loading = null;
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
    const fontSize = options.fontSize || 14;
    this.editor = monaco.editor.create(this.hostEl, {
      value: '',
      language: 'html',
      theme: this.dark ? DARK_THEME : LIGHT_THEME,
      automaticLayout: true,
      fontFamily: "ui-monospace, 'SF Mono', 'JetBrains Mono', 'Cascadia Code', Menlo, Consolas, monospace",
      fontSize,
      lineHeight: Math.round(fontSize * 1.65),
      letterSpacing: 0.1,
      tabSize: options.tabSize || 2,
      insertSpaces: true,
      wordWrap: options.wordWrap === false ? 'off' : 'on',
      wrappingIndent: 'indent',
      minimap: { enabled: typeof window !== 'undefined' && window.innerWidth >= 1100 && !(window.matchMedia?.('(pointer: coarse)').matches) },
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

  setTheme(dark) {
    this.dark = dark;
    if (this.monaco) this.monaco.editor.setTheme(dark ? DARK_THEME : LIGHT_THEME);
  }

  setOptions(opts) {
    if (!this.editor) return;
    if (opts.fontSize) this.editor.updateOptions({ fontSize: opts.fontSize, lineHeight: Math.round(opts.fontSize * 1.65) });
    if (opts.wordWrap !== undefined) this.editor.updateOptions({ wordWrap: opts.wordWrap ? 'on' : 'off' });
    if (opts.tabSize) this.editor.updateOptions({ tabSize: opts.tabSize });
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