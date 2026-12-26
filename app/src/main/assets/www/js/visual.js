// WebNeo · visual editor: pick elements on the live preview and edit text / styles / attributes / structure
import { icon } from './icons.js';
import { esc, toast } from './ui.js';
import { PreviewHost, buildPreviewHtml, patchHtmlBody, fitDevice, DEVICES, emptyPreviewHtml } from './preview.js';
import { VISUAL_COMPONENTS } from './templates.js';

const TABS = [
  { id: 'style', label: '样式' },
  { id: 'content', label: '内容' },
  { id: 'attrs', label: '属性' },
  { id: 'components', label: '组件' },
];

const FONT_WEIGHTS = [
  { v: '400', t: '常规' }, { v: '500', t: '中等' }, { v: '600', t: '半粗' }, { v: '700', t: '粗体' }, { v: '800', t: '特粗' },
];
const DISPLAYS = [
  { v: 'block', t: '块级' }, { v: 'flex', t: '弹性' }, { v: 'grid', t: '网格' }, { v: 'inline-block', t: '行内块' }, { v: 'none', t: '隐藏' },
];
const JUSTIFY = [
  { v: 'flex-start', t: '起始' }, { v: 'center', t: '居中' }, { v: 'flex-end', t: '末尾' }, { v: 'space-between', t: '两端' }, { v: 'space-around', t: '环绕' },
];
const ALIGN = [
  { v: 'stretch', t: '拉伸' }, { v: 'flex-start', t: '起始' }, { v: 'center', t: '居中' }, { v: 'flex-end', t: '末尾' },
];
const QUICK_ATTRS = ['class', 'id', 'href', 'src', 'alt', 'title', 'placeholder', 'target', 'aria-label', 'type', 'value'];
const POSITIONS = [
  { v: 'static', t: '默认' }, { v: 'relative', t: '相对' }, { v: 'absolute', t: '绝对' }, { v: 'fixed', t: '固定' }, { v: 'sticky', t: '粘性' },
];
const BORDER_STYLES = [
  { v: 'none', t: '无' }, { v: 'solid', t: '实线' }, { v: 'dashed', t: '虚线' }, { v: 'dotted', t: '点线' },
];
const PX_PROPS = new Set([
  'font-size', 'border-radius', 'padding', 'margin', 'gap', 'width', 'height',
  'min-width', 'min-height', 'max-width', 'max-height',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'top', 'right', 'bottom', 'left', 'border-width', 'line-height', 'letter-spacing',
]);

function hexToRgb(hex) { /* not needed on parent side */ }

export class VisualEditor {
  /**
   * @param {object} deps
   *  els: { stage, wrap, frame, panel, tabs, body, selTag, selTitle, selActions, crumb, hint, handle, undoBtn, redoBtn, reloadBtn }
   *  bridge: { getProject, getHtmlPath, setHtml(html, {fromVisual}), toast, getDevice }
   */
  constructor(deps) {
    this.els = deps.els;
    this.bridge = deps.bridge;
    this.host = null;
    this.ready = false;
    this.selected = null;
    this.tab = 'style';
    this.lastBody = '';
    this.undoStack = [];
    this.redoStack = [];
    this.insertMode = 'auto';
    this._typingTimer = null;
    this._lastHistoryAt = 0;
    this._histTimer = null;
    this._restoring = false;
    this._bound = false;
    this._resizeObs = null;
  }

  init() {
    if (this._bound) return;
    this._bound = true;
    this.host = new PreviewHost(this.els.frame, {
      name: 'visual',
      onVisualReady: () => { this.ready = true; },
      onSelect: (info) => this._handleSelect(info),
      onDeselect: () => this._handleDeselect(),
      onBody: (html, reason) => this._handleBody(html, reason),
      onRestored: () => { /* body message follows */ },
      onNotice: (text) => { if (text) toast(text, { duration: 2600 }); },
    });
    this.els.undoBtn.addEventListener('click', () => this.undo());
    this.els.redoBtn.addEventListener('click', () => this.redo());
    this.els.reloadBtn?.addEventListener('click', () => this.render());
    this.els.closeBtn?.addEventListener('click', () => this.closePanel());
    this.els.handle?.addEventListener('click', () => {
      if (!this.els.panel.classList.contains('open')) return;
      const p = this.els.panel;
      if (p.classList.contains('expanded')) { p.classList.remove('expanded'); }
      else { p.classList.add('expanded'); p.classList.remove('collapsed'); }
    });
    if (window.ResizeObserver) {
      this._resizeObs = new ResizeObserver(() => { if (!this.els.stage.hidden) this._fit(); });
      this._resizeObs.observe(this.els.stage);
    } else {
      window.addEventListener('resize', () => this._fit());
    }
    this._renderHeader();
    this._renderTabs();
    this._renderPanel();
  }

  /** Visual stage is edge-to-edge: no phone bezel, the page fills the whole stage. */
  _fit() {
    const wrap = this.els.wrap;
    if (!wrap) return;
    wrap.classList.remove('is-phone', 'is-tablet', 'is-desktop');
    wrap.style.left = '0';
    wrap.style.top = '0';
    wrap.style.width = '100%';
    wrap.style.height = '100%';
    wrap.style.transform = 'none';
    const chrome = wrap.querySelector('.device-chrome');
    if (chrome) { chrome.style.width = '100%'; chrome.style.height = '100%'; }
  }

  /** 弹出对象调整台（选中组件时自动调用，也可从「更多」菜单主动打开）。 */
  openPanel() {
    const p = this.els.panel;
    if (!p) return;
    p.classList.remove('collapsed');
    p.classList.add('open');
  }

  /** 收起对象调整台并取消选中。 */
  closePanel() {
    const p = this.els.panel;
    if (!p) return;
    p.classList.remove('open', 'expanded');
    this.post({ cmd: 'deselect' });
    this._handleDeselect();
  }

  _handleDeselect() {
    this.els.panel?.classList.remove('open', 'expanded');
    this.selected = null;
    this._renderHeader();
    this._renderTabs();
    this._renderPanel();
    this._updateHistoryButtons();
  }

  _device() { return DEVICES[this.bridge.getDevice?.() || 'phone'] || DEVICES.phone; }

  /** (Re)load the visual preview from the project source. */
  async render({ keepHistory = false } = {}) {
    const project = this.bridge.getProject?.();
    this.ready = false;
    this.selected = null;
    this.els.panel?.classList.remove('open', 'expanded');
    if (!keepHistory) { this.undoStack = []; this.redoStack = []; }
    this.lastBody = '';
    if (!project || !this.bridge.getHtmlPath?.()) {
      this.els.frame.srcdoc = emptyPreviewHtml('请先新建一个带 index.html 的项目');
      this._renderHeader(); this._renderTabs(); this._renderPanel(); this._updateHistoryButtons();
      return;
    }
    this._fit();
    const html = await buildPreviewHtml(project, { mode: 'visual', htmlPath: this.bridge.getHtmlPath() });
    this.els.frame.srcdoc = html;
    this._renderHeader(); this._renderTabs(); this._renderPanel(); this._updateHistoryButtons();
    this._flashHint('轻点页面中的元素即可选中并编辑');
  }

  _flashHint(text) {
    const h = this.els.hint;
    if (!h) return;
    h.textContent = text;
    h.classList.add('show');
    clearTimeout(this._hintTimer);
    this._hintTimer = setTimeout(() => h.classList.remove('show'), 2200);
  }

  post(msg) {
    if (!this.ready) return;
    this.host.post(msg);
  }

  /* ------------------------------ messages from iframe ------------------------------ */

  _handleSelect(info) {
    this.selected = info;
    this.openPanel();
    this._renderHeader();
    // Avoid re-rendering the panel while the user is typing in a field (keeps caret stable)
    const ae = document.activeElement;
    const editing = ae && this.els.body.contains(ae) && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT');
    if (!editing) {
      if (this.tab === 'content' || this.tab === 'attrs') this._renderPanel();
      else this._refreshDynamicValues();
    }
    this._updateHistoryButtons();
  }

  _handleBody(html, reason) {
    if (reason === 'init') {
      this.lastBody = html;
      if (!this.selected) { this._updateHistoryButtons(); }
      return;
    }
    if (this.bridge.isPhpVisual?.()) {
      const prev = this.lastBody;
      let res = null;
      try { res = this.bridge.applyPhpBody?.(prev, html, { silent: reason === 'restore' }); } catch (e) {
        res = { rejected: [String(e && e.message ? e.message : e)] };
      }
      this.lastBody = html;
      this._updateHistoryButtons();
      if (res && res.rejected && res.rejected.length) {
        toast(res.rejected[0], { duration: 2800 });
        // Re-render from the PHP source so the live page matches what was actually saved.
        setTimeout(() => this.render({ keepHistory: true }), 30);
      }
      return;
    }
    if (reason === 'restore') {
      this.lastBody = html;
      this._restoring = false;
      this.bridge.setHtml?.(patchHtmlBody(this.bridge.getSourceHtml?.() ?? '', html), { fromVisual: true, silent: true });
      this._updateHistoryButtons();
      return;
    }
    this.lastBody = html;
    this.bridge.setHtml?.(patchHtmlBody(this.bridge.getSourceHtml?.() ?? '', html), { fromVisual: true });
    this._updateHistoryButtons();
  }

  /* ------------------------------ history ------------------------------ */

  pushHistory(force = false) {
    if (this._restoring || !this.lastBody) return;
    const now = Date.now();
    if (!force && now - this._lastHistoryAt < 650) return;
    this._lastHistoryAt = now;
    const top = this.undoStack[this.undoStack.length - 1];
    if (top === this.lastBody) return;
    this.undoStack.push(this.lastBody);
    if (this.undoStack.length > 30) this.undoStack.shift();
    this.redoStack = [];
    this._updateHistoryButtons();
  }

  undo() {
    if (!this.undoStack.length) return;
    const prev = this.undoStack.pop();
    this.redoStack.push(this.lastBody);
    this._restore(prev);
  }

  redo() {
    if (!this.redoStack.length) return;
    const next = this.redoStack.pop();
    this.undoStack.push(this.lastBody);
    this._restore(next);
  }

  _restore(html) {
    this._restoring = true;
    this.selected = null;
    this.els.panel?.classList.remove('open', 'expanded');
    this._renderHeader(); this._renderTabs(); this._renderPanel();
    if (this.bridge.isPhpVisual?.()) {
      // PHP pages must be re-rendered (not injected as raw HTML) so PHP execution and local
      // asset rewriting stay intact; the previous body is written back to the .php source first.
      this._restoring = false;
      try { this.bridge.applyPhpBody?.(this.lastBody, html, { silent: true }); } catch { /* ignore */ }
      this.render({ keepHistory: true });
      this._updateHistoryButtons();
      toast('已恢复上一步', { duration: 1200 });
      return;
    }
    this.post({ cmd: 'restore', html });
    this._updateHistoryButtons();
    toast('已恢复上一步', { duration: 1200 });
  }

  _updateHistoryButtons() {
    const du = !this.undoStack.length || !this.ready;
    const dr = !this.redoStack.length || !this.ready;
    this.els.undoBtn.disabled = du;
    this.els.redoBtn.disabled = dr;
    for (const b of (this.els.undoExtras || [])) b.disabled = du;
    for (const b of (this.els.redoExtras || [])) b.disabled = dr;
  }

  /* ------------------------------ commands ------------------------------ */

  cmdSetStyle(prop, value) {
    if (!this.selected) return;
    this.pushHistory();
    this.post({ cmd: 'setStyle', id: this.selected.id, prop, value });
    if (value === '' || value == null) delete this.selected.styles[this._styleKey(prop)];
    else this.selected.styles[this._styleKey(prop)] = this._numericValue(prop, value);
  }

  _styleKey(prop) {
    return String(prop).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  }

  _numericValue(prop, value) {
    const m = String(value).match(/^-?[\d.]+/);
    const n = m ? parseFloat(m[0]) : value;
    if (PX_PROPS.has(prop)) return n || 0;
    if (prop === 'font-weight') return String(n);
    if (prop === 'opacity') return Number.isFinite(n) ? n : 1;
    return value;
  }

  cmdSetText(text) {
    if (!this.selected) return;
    this.pushHistory(true);
    this.selected.text = text;
    this.post({ cmd: 'setText', id: this.selected.id, text });
  }

  cmdSetAttr(name, value) {
    if (!this.selected) return;
    this.pushHistory(true);
    this.post({ cmd: 'setAttr', id: this.selected.id, name, value });
  }

  cmdRemoveAttr(name) {
    if (!this.selected) return;
    this.pushHistory(true);
    this.post({ cmd: 'removeAttr', id: this.selected.id, name });
  }

  cmdRenameAttr(oldName, newName, value) {
    if (!this.selected || oldName === newName) return;
    this.pushHistory(true);
    this.post({ cmd: 'removeAttr', id: this.selected.id, name: oldName });
    setTimeout(() => this.post({ cmd: 'setAttr', id: this.selected.id, name: newName, value }), 40);
  }

  cmdParent() { if (this.selected && !this.selected.isBody) this.post({ cmd: 'parent' }); }
  cmdDuplicate() { if (this.selected && !this.selected.isBody) { this.pushHistory(true); this.post({ cmd: 'duplicate', id: this.selected.id }); } }
  cmdDelete() { if (this.selected && !this.selected.isBody) { this.pushHistory(true); this.post({ cmd: 'delete', id: this.selected.id }); } }
  cmdMove(dir) { if (this.selected && !this.selected.isBody) { this.pushHistory(true); this.post({ cmd: 'move', id: this.selected.id, dir }); } }

  cmdInsert(comp) {
    let position = 'inside';
    if (this.insertMode === 'inside' || this.insertMode === 'after') position = this.insertMode;
    else if (this.selected && !this.selected.isBody) position = this.selected.isContainer ? 'inside' : 'after';
    this.pushHistory(true);
    this.post({ cmd: 'insert', id: this.selected?.id, html: comp.html, position });
    const where = position === 'inside' ? (this.selected && !this.selected.isBody ? `&lt;${this.selected.tag}&gt; 内部` : '页面末尾') : '选中元素之后';
    this._flashHint(`已插入「${comp.label}」→ ${where.replace(/&lt;|&gt;/g, '')}`);
  }

  /* ------------------------------ header / tabs ------------------------------ */

  _isMetaOnly() { return !!this.selected?.isBody; }

  _renderHeader() {
    const s = this.selected;
    if (!s) {
      this.els.selTag.textContent = '未选中';
      this.els.selTag.classList.add('empty');
      this.els.selTitle.textContent = '在预览中点选元素';
      this.els.crumb.textContent = '轻点预览中的任意元素开始编辑';
    } else {
      this.els.selTag.textContent = s.label || s.tag;
      this.els.selTag.classList.remove('empty');
      this.els.selTitle.textContent = `${s.rect.w}×${s.rect.h}px${s.hasChildren ? ` · ${s.childCount} 个子元素` : ''}`;
      this.els.crumb.textContent = s.locked
        ? 'PHP 动态输出 · 该元素不可编辑，请选择静态 HTML 元素'
        : (s.path.length > 46 ? '…' + s.path.slice(-46) : s.path);
    }
    const dis = !s || s.isBody;
    this.els.selActions.innerHTML = `
      <button class="icon-btn" data-action="parent" title="选择父级元素" ${!s || s.isBody ? 'disabled' : ''}>${icon('account_tree')}</button>
      <button class="icon-btn" data-action="up" title="上移一层" ${dis ? 'disabled' : ''}>${icon('arrow_upward')}</button>
      <button class="icon-btn" data-action="down" title="下移一层" ${dis ? 'disabled' : ''}>${icon('arrow_downward')}</button>
      <button class="icon-btn" data-action="duplicate" title="复制元素" ${dis ? 'disabled' : ''}>${icon('content_copy')}</button>
      <button class="icon-btn danger" data-action="delete" title="删除元素" ${dis ? 'disabled' : ''}>${icon('delete')}</button>`;
    this.els.selActions.querySelectorAll('[data-action]').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.action;
      if (a === 'parent') this.cmdParent();
      else if (a === 'up') this.cmdMove('up');
      else if (a === 'down') this.cmdMove('down');
      else if (a === 'duplicate') this.cmdDuplicate();
      else if (a === 'delete') this.cmdDelete();
    }));
  }

  _renderTabs() {
    this.els.tabs.innerHTML = TABS.map((t) => `<button class="vtab ${this.tab === t.id ? 'active' : ''}" role="tab" data-tab="${t.id}">${t.label}</button>`).join('');
    this.els.tabs.querySelectorAll('.vtab').forEach((b) => b.addEventListener('click', () => {
      this.tab = b.dataset.tab;
      this._renderTabs();
      this._renderPanel();
    }));
  }

  /* ------------------------------ panel rendering ------------------------------ */

  _renderPanel() {
    const body = this.els.body;
    if (!this.selected && this.tab !== 'components') {
      if (this.tab === 'style' || this.tab === 'content' || this.tab === 'attrs') {
        // guide user to components tab: show placeholder + quick switch
        body.innerHTML = `
          <div class="vp-empty">
            ${icon('touch_app')}
            <p><strong>还没有选中元素</strong></p>
            <p>在上方预览中轻点任意元素，即可编辑它的样式、文字与属性。</p>
            <button class="btn btn-tonal btn-sm" id="vpGoComponents" style="margin-top:10px">${icon('widgets')}直接插入组件</button>
          </div>`;
        body.querySelector('#vpGoComponents')?.addEventListener('click', () => { this.tab = 'components'; this._renderTabs(); this._renderPanel(); });
        return;
      }
    }
    if (this.tab === 'style') this._renderStyleTab();
    else if (this.tab === 'content') this._renderContentTab();
    else if (this.tab === 'attrs') this._renderAttrsTab();
    else this._renderComponentsTab();
    this._updateHistoryButtons();
  }

  _refreshDynamicValues() {
    // selected info changed (e.g. moving up/down/parent) — only header refreshed; re-render static tabs
    if (this.tab === 'style' || this.tab === 'content' || this.tab === 'attrs') this._renderPanel();
  }

  /* ---------- style tab ---------- */

  _colorField(prop, value, { clear = false } = {}) {
    const hex = value || '#000000';
    return `<div class="color-field" data-color-prop="${prop}">
      <input type="color" value="${esc(hex)}" aria-label="${prop}">
      <span class="cf-hex">${value ? esc(value) : '未设置'}</span>
      ${clear ? `<button class="cf-clear" data-clear="${prop}" title="清除颜色" aria-label="清除颜色">${icon('close')}</button>` : ''}
    </div>`;
  }

  _miniSeg(prop, options, value, { icons = false } = {}) {
    return `<div class="mini-seg" data-seg-prop="${prop}">${options.map((o) => `
      <button class="mini-opt ${String(o.v) === String(value) ? 'active' : ''}" data-value="${esc(o.v)}" title="${esc(o.t)}">
        ${icons ? icon(o.v) : ''}${icons ? '' : `<span>${esc(o.t)}</span>`}
      </button>`).join('')}</div>`;
  }

  _rangeRow(prop, value, min, max, { step = 1, unit = 'px', disabled = false } = {}) {
    const v = Math.max(min, Math.min(max, Math.round(Number(value) || 0)));
    return `<div class="range-row">
      <input type="range" min="${min}" max="${max}" step="${step}" value="${v}" data-range-prop="${prop}" ${disabled ? 'disabled' : ''} aria-label="${prop}">
      <span class="ctrl-val" data-range-val="${prop}">${v}${unit}</span>
    </div>`;
  }

  _numField(label, prop, value, { placeholder = '自动', unit = 'px', step = 1 } = {}) {
    const has = value !== '' && value !== null && value !== undefined && Number.isFinite(Number(value));
    const v = has ? Math.round(Number(value) * 100) / 100 : '';
    return `<label class="prop-field">
      <span>${esc(label)}</span>
      <input type="number" inputmode="decimal" data-num-prop="${esc(prop)}" value="${v}" placeholder="${esc(placeholder)}" step="${step}" aria-label="${esc(label)}">
      <em>${esc(unit)}</em>
    </label>`;
  }

  _sideFields(prefix, st) {
    return `<div class="prop-grid prop-grid-sides">
      ${this._numField('上', `${prefix}-top`, st[this._styleKey(prefix + '-top')])}
      ${this._numField('右', `${prefix}-right`, st[this._styleKey(prefix + '-right')])}
      ${this._numField('下', `${prefix}-bottom`, st[this._styleKey(prefix + '-bottom')])}
      ${this._numField('左', `${prefix}-left`, st[this._styleKey(prefix + '-left')])}
    </div>`;
  }

  _renderStyleTab() {
    const s = this.selected;
    const st = s.styles || {};
    const isFlexish = st.display === 'flex' || st.display === 'grid';
    const body = this.els.body;
    body.innerHTML = `
      ${s.isBody ? `<div class="vp-hint">${icon('info')}<span>正在编辑 <b>&lt;body&gt;</b>（整个页面）。建议选择内部的具体元素来修改样式。</span></div>` : ''}
      <div class="vp-section">
        <div class="vp-section-title">颜色</div>
        <div class="ctrl-row"><span class="ctrl-label">文字</span><div class="ctrl-main">${this._colorField('color', st.color)}</div></div>
        <div class="ctrl-row"><span class="ctrl-label">背景</span><div class="ctrl-main">${this._colorField('background-color', st.backgroundColor, { clear: true })}</div></div>
      </div>
      <div class="vp-section">
        <div class="vp-section-title">文字排版</div>
        <div class="ctrl-row">
          <span class="ctrl-label">字号</span>
          <div class="ctrl-main">
            <div class="stepper">
              <button data-step="-2" aria-label="减小字号">${icon('remove')}</button>
              <input type="number" data-fontsize value="${Math.round(st.fontSize || 16)}" min="8" max="200" aria-label="字号">
              <button data-step="2" aria-label="增大字号">${icon('add')}</button>
            </div>
            <span class="ctrl-val">px</span>
          </div>
        </div>
        <div class="ctrl-row"><span class="ctrl-label">字重</span><div class="ctrl-main">${this._miniSeg('font-weight', FONT_WEIGHTS, st.fontWeight)}</div></div>
        <div class="ctrl-row"><span class="ctrl-label">对齐</span><div class="ctrl-main">${this._miniSeg('text-align', [
          { v: 'left', t: '左对齐' }, { v: 'center', t: '居中' }, { v: 'right', t: '右对齐' }, { v: 'justify', t: '两端对齐' },
        ], st.textAlign, { icons: false })}</div></div>
        <div class="prop-grid prop-grid-gap">
          ${this._numField('行高', 'line-height', st.lineHeight, { placeholder: '默认' })}
          ${this._numField('字距', 'letter-spacing', st.letterSpacing, { placeholder: '默认' })}
        </div>
      </div>
      <div class="vp-section">
        <div class="vp-section-title">尺寸</div>
        <div class="prop-grid">
          ${this._numField('宽度', 'width', st.width)}
          ${this._numField('高度', 'height', st.height)}
          ${this._numField('最小宽', 'min-width', st.minWidth, { placeholder: '无' })}
          ${this._numField('最小高', 'min-height', st.minHeight, { placeholder: '无' })}
          ${this._numField('最大宽', 'max-width', st.maxWidth, { placeholder: '无' })}
          ${this._numField('最大高', 'max-height', st.maxHeight, { placeholder: '无' })}
        </div>
      </div>
      <div class="vp-section">
        <div class="vp-section-title">内 / 外边距</div>
        <div class="box-subtitle">内边距（padding）</div>
        ${this._sideFields('padding', st)}
        <div class="box-subtitle" style="margin-top:10px">外边距（margin）</div>
        ${this._sideFields('margin', st)}
      </div>
      <div class="vp-section">
        <div class="vp-section-title">边框与圆角</div>
        <div class="ctrl-row"><span class="ctrl-label">圆角</span><div class="ctrl-main">${this._rangeRow('border-radius', st.borderRadius, 0, 96)}</div></div>
        <div class="ctrl-row"><span class="ctrl-label">元素间距</span><div class="ctrl-main">${this._rangeRow('gap', st.gap, 0, 64, { disabled: !isFlexish })}</div></div>
        <div class="prop-grid prop-grid-gap">
          ${this._numField('边框宽', 'border-width', st.borderWidth, { placeholder: '0' })}
        </div>
        <div class="ctrl-row"><span class="ctrl-label">边框色</span><div class="ctrl-main">${this._colorField('border-color', st.borderColor)}</div></div>
        <div class="ctrl-row"><span class="ctrl-label">边框样式</span><div class="ctrl-main">${this._miniSeg('border-style', BORDER_STYLES, st.borderStyle || 'none')}</div></div>
      </div>
      <div class="vp-section">
        <div class="vp-section-title">布局</div>
        <div class="ctrl-row"><span class="ctrl-label">显示</span><div class="ctrl-main">${this._miniSeg('display', DISPLAYS, st.display)}</div></div>
        <div class="ctrl-row"><span class="ctrl-label">方向</span><div class="ctrl-main">${this._miniSeg('flex-direction', [
          { v: 'row', t: '横向排列' }, { v: 'column', t: '纵向排列' },
        ], st.flexDirection, { icons: false })}</div></div>
        <div class="ctrl-row"><span class="ctrl-label">主轴</span><div class="ctrl-main">${this._miniSeg('justify-content', JUSTIFY, st.justifyContent)}</div></div>
        <div class="ctrl-row"><span class="ctrl-label">交叉轴</span><div class="ctrl-main">${this._miniSeg('align-items', ALIGN, st.alignItems)}</div></div>
        <div class="ctrl-row"><span class="ctrl-label">定位</span><div class="ctrl-main">${this._miniSeg('position', POSITIONS, st.position || 'static')}</div></div>
        <div class="prop-grid prop-grid-sides">
          ${this._numField('上', 'top', st.top)}
          ${this._numField('右', 'right', st.right)}
          ${this._numField('下', 'bottom', st.bottom)}
          ${this._numField('左', 'left', st.left)}
        </div>
      </div>`;
    this._bindStyleTab(body);
  }

  _bindStyleTab(root) {
    // color fields
    root.querySelectorAll('.color-field').forEach((field) => {
      const prop = field.dataset.colorProp;
      const input = field.querySelector('input[type=color]');
      const hexEl = field.querySelector('.cf-hex');
      input.addEventListener('input', () => {
        hexEl.textContent = input.value;
        this.cmdSetStyle(prop, input.value);
      });
      field.querySelector('.cf-clear')?.addEventListener('click', () => {
        hexEl.textContent = '未设置';
        this.cmdSetStyle(prop, '');
      });
    });
    // font size stepper
    const fsWrap = root.querySelector('.stepper');
    if (fsWrap) {
      const inp = fsWrap.querySelector('input[data-fontsize]');
      const apply = (v) => {
        v = Math.max(8, Math.min(200, Math.round(Number(v) || 16)));
        inp.value = v;
        this.cmdSetStyle('font-size', v + 'px');
      };
      fsWrap.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => apply(Number(inp.value) + Number(b.dataset.step))));
      inp.addEventListener('change', () => apply(inp.value));
    }
    // mini segmented controls
    root.querySelectorAll('.mini-seg').forEach((seg) => {
      const prop = seg.dataset.segProp;
      seg.querySelectorAll('.mini-opt').forEach((b) => b.addEventListener('click', () => {
        const value = b.dataset.value;
        seg.querySelectorAll('.mini-opt').forEach((x) => x.classList.toggle('active', x === b));
        this.cmdSetStyle(prop, value);
        if (prop === 'display') this._renderPanel(); // flex rows enable/disable
      }));
    });
    // numeric property fields (width / height / margin / padding / border / position offsets …)
    root.querySelectorAll('input[data-num-prop]').forEach((inp) => {
      const prop = inp.dataset.numProp;
      const apply = () => {
        const raw = String(inp.value || '').trim();
        if (raw === '') { this.cmdSetStyle(prop, ''); return; }
        const n = Number(raw);
        if (!Number.isFinite(n)) { inp.value = ''; return; }
        this.cmdSetStyle(prop, `${n}px`);
      };
      inp.addEventListener('change', apply);
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
      });
    });
    // range sliders
    root.querySelectorAll('input[type=range]').forEach((r) => {
      const prop = r.dataset.rangeProp;
      const valEl = root.querySelector(`[data-range-val="${prop}"]`);
      r.addEventListener('input', () => {
        valEl.textContent = `${r.value}px`;
        this.cmdSetStyle(prop, `${r.value}px`);
      });
    });
  }

  /* ---------- content tab ---------- */

  _renderContentTab() {
    const s = this.selected;
    const body = this.els.body;
    const text = s.text || '';
    body.innerHTML = `
      <div class="vp-hint">${icon('edit')}<span>正在编辑 <b>&lt;${esc(s.tag)}&gt;</b> 的文字内容，修改会自动写回 ${s.php ? 'PHP（仅静态文本）' : 'HTML'} 源码。</span></div>
      <textarea class="inp vp-textarea" id="vpText" placeholder="输入文本内容…" ${s.isBody ? 'disabled' : ''}>${esc(text)}</textarea>
      ${s.hasChildren ? `<p class="vp-note warn">${icon('warning')}<span>该元素包含 ${s.childCount} 个子元素。直接输入文本会替换它的全部内容（包括子元素），请谨慎操作。</span></p>` : ''}
      ${s.isBody ? `<p class="vp-note">${icon('info')}<span>body 不支持直接编辑文本，请选择内部元素。</span></p>` : ''}
      <p class="vp-note">${icon('info')}<span>输入停止约 0.4 秒后自动应用；也可以在预览中直接点选其他文字元素。</span></p>`;
    const ta = body.querySelector('#vpText');
    if (!ta) return;
    ta.addEventListener('input', () => {
      clearTimeout(this._typingTimer);
      const v = ta.value;
      this._typingTimer = setTimeout(() => this.cmdSetText(v), 420);
    });
    ta.addEventListener('blur', () => {
      if (ta.dataset.dirty === '1') return;
    });
  }

  /* ---------- attributes tab ---------- */

  _renderAttrsTab() {
    const s = this.selected;
    const body = this.els.body;
    const attrs = Object.entries(s.attrs || {});
    body.innerHTML = `
      <div class="vp-hint">${icon('data_object')}<span><b>&lt;${esc(s.tag)}&gt;</b> 的属性。修改后按回车或失焦生效。</span></div>
      <div class="attr-list" id="vpAttrList">
        ${attrs.length ? attrs.map(([name, value]) => `
          <div class="attr-row" data-attr="${esc(name)}">
            <input class="inp attr-name" value="${esc(name)}" aria-label="属性名" spellcheck="false">
            <input class="inp attr-val" value="${esc(value)}" aria-label="属性值" spellcheck="false">
            <button class="attr-del" title="删除属性" aria-label="删除属性 ${esc(name)}">${icon('delete')}</button>
          </div>`).join('') : `<p class="vp-note">${icon('info')}<span>这个元素还没有任何属性。</span></p>`}
      </div>
      <div class="vp-section-title" style="margin-top:4px">添加属性</div>
      <div class="attr-add">
        <input class="inp attr-name" id="vpNewAttrName" placeholder="名称，如 class" aria-label="新属性名" spellcheck="false" autocapitalize="off">
        <input class="inp attr-val" id="vpNewAttrVal" placeholder="属性值" aria-label="新属性值" spellcheck="false">
        <button class="btn btn-tonal btn-sm" id="vpAddAttr">${icon('add')}添加</button>
      </div>
      <div class="quick-attrs">${QUICK_ATTRS.map((a) => `<button class="q-attr" data-quick="${a}">${a}</button>`).join('')}</div>`;

    body.querySelectorAll('.attr-row').forEach((row) => {
      const oldName = row.dataset.attr;
      const nameInp = row.querySelector('.attr-name');
      const valInp = row.querySelector('.attr-val');
      valInp.addEventListener('change', () => this.cmdSetAttr(oldName, valInp.value));
      nameInp.addEventListener('change', () => {
        const nn = nameInp.value.trim();
        if (!nn) { nameInp.value = oldName; return; }
        if (nn === oldName) return;
        if (!/^[a-zA-Z_:][a-zA-Z0-9_:.-]*$/.test(nn)) { toast('属性名不合法', { type: 'error' }); nameInp.value = oldName; return; }
        this.cmdRenameAttr(oldName, nn, valInp.value);
      });
      row.querySelector('.attr-del').addEventListener('click', () => this.cmdRemoveAttr(oldName));
    });

    const nameEl = body.querySelector('#vpNewAttrName');
    const valEl = body.querySelector('#vpNewAttrVal');
    const addAttr = () => {
      const n = nameEl.value.trim();
      if (!n) { nameEl.focus(); return; }
      if (!/^[a-zA-Z_:][a-zA-Z0-9_:.-]*$/.test(n)) { toast('属性名不合法', { type: 'error' }); return; }
      this.cmdSetAttr(n, valEl.value);
      nameEl.value = ''; valEl.value = '';
      nameEl.focus();
    };
    body.querySelector('#vpAddAttr').addEventListener('click', addAttr);
    valEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addAttr(); } });
    body.querySelectorAll('.q-attr').forEach((b) => b.addEventListener('click', () => {
      nameEl.value = b.dataset.quick;
      if (b.dataset.quick === 'className') nameEl.value = 'class';
      valEl.focus();
    }));
  }

  /* ---------- components tab ---------- */

  _renderComponentsTab() {
    const body = this.els.body;
    const s = this.selected;
    const modes = [
      { v: 'auto', t: '自动判断' }, { v: 'inside', t: '内部' }, { v: 'after', t: '后方' },
    ];
    body.innerHTML = `
      <div class="vp-hint">${icon('widgets')}<span>${s ? `点击组件插入到 <b>&lt;${esc(s.tag)}&gt;</b> 附近，插入后可立即继续编辑。` : '点击组件即可添加到页面末尾。'}</span></div>
      <div class="ctrl-row" style="margin-bottom:12px">
        <span class="ctrl-label">插入位置</span>
        <div class="ctrl-main"><div class="mini-seg" id="vpInsertMode">${modes.map((m) => `<button class="mini-opt ${this.insertMode === m.v ? 'active' : ''}" data-value="${m.v}">${m.t}</button>`).join('')}</div></div>
      </div>
      <div class="comp-grid">
        ${VISUAL_COMPONENTS.map((c) => `<button class="comp-tile" data-comp="${c.id}">${icon(c.icon)}<span>${esc(c.label)}</span></button>`).join('')}
      </div>`;
    body.querySelectorAll('#vpInsertMode .mini-opt').forEach((b) => b.addEventListener('click', () => {
      this.insertMode = b.dataset.value;
      body.querySelectorAll('#vpInsertMode .mini-opt').forEach((x) => x.classList.toggle('active', x === b));
    }));
    body.querySelectorAll('[data-comp]').forEach((b) => b.addEventListener('click', () => {
      const comp = VISUAL_COMPONENTS.find((c) => c.id === b.dataset.comp);
      if (comp) this.cmdInsert(comp);
    }));
  }
}