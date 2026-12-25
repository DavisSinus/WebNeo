// WebNeo · mobile cursor teardrop (水滴) for Monaco
// Touch screens have a fat finger problem: a 1px caret is impossible to hit and
// Monaco's native touch selection is fiddly. This module hangs a draggable teardrop
// under the caret (or under both ends of a selection) and opens a quick-action
// bubble (剪切 / 复制 / 粘贴 / 全选 / 撤销 / 重做 / 格式化) when tapped.
import { icon } from './icons.js';
import { copyText, toast } from './ui.js';

const DROP_SVG = '<svg viewBox="0 0 24 30" aria-hidden="true"><path d="M12 1.1c.35 0 .66.17.86.46C14.6 4.4 22 14.2 22 19.9a10 10 0 0 1-20 0C2 14.2 9.4 4.4 11.14 1.56c.2-.29.51-.46.86-.46Z"/></svg>';
const CUT_SVG = '<svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M9.64 7.64c.23-.5.36-1.05.36-1.64 0-2.21-1.79-4-4-4S2 3.79 2 6s1.79 4 4 4c.59 0 1.14-.13 1.64-.36L10 12l-2.36 2.36C7.14 14.13 6.59 14 6 14c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4c0-.59-.13-1.14-.36-1.64L12 14l7 7h3v-1L9.64 7.64zM6 8c-1.1 0-2-.89-2-2s.9-2 2-2 2 .89 2 2-.9 2-2 2zm0 12c-1.1 0-2-.89-2-2s.9-2 2-2 2 .89 2 2-.9 2-2 2zM19 3l-6 6 2 2 7-7V3z"/></svg>';

const ACTIONS = [
  { id: 'cut', svg: CUT_SVG, label: '剪切' },
  { id: 'copy', svg: icon('content_copy'), label: '复制' },
  { id: 'paste', svg: icon('content_paste'), label: '粘贴' },
  { id: 'all', svg: icon('select_all'), label: '全选' },
  { id: 'undo', svg: icon('undo'), label: '撤销' },
  { id: 'redo', svg: icon('redo'), label: '重做' },
  { id: 'format', svg: icon('auto_fix_high'), label: '格式化' },
];

// Teardrop box (px) & where the tip sits inside it — keep in sync with css/app.css.
const DROP_W = 26;
const DROP_H = 33;
const TIP_X = 13;
const TIP_Y = 1.3;

const DRAG_THRESHOLD = 6;

export function attachMobileCursor(host) {
  const editor = host?.editor;
  const monaco = host?.monaco;
  const pane = host?.hostEl?.parentElement;
  if (!editor || !monaco || !pane) return null;

  const layer = document.createElement('div');
  layer.className = 'cursor-layer';
  layer.id = 'cursorLayer';
  const dropHtml = (kind) => `<div class="cursor-drop" data-drop="${kind}" hidden>${DROP_SVG}</div>`;
  layer.innerHTML =
    dropHtml('cursor') + dropHtml('sel-start') + dropHtml('sel-end') +
    '<div class="cursor-menu" hidden role="toolbar" aria-label="编辑操作">' +
      ACTIONS.map((a) => `<button type="button" data-act="${a.id}" aria-label="${a.label}">${a.svg}<span>${a.label}</span></button>`).join('') +
    '</div>' +
    '<div class="cursor-paste" hidden>' +
      '<textarea class="cursor-paste-input" rows="2" placeholder="长按此处粘贴剪贴板内容"></textarea>' +
      '<div class="cursor-paste-actions"><button type="button" class="cp-cancel">取消</button><button type="button" class="cp-ok">粘贴</button></div>' +
    '</div>';
  pane.appendChild(layer);

  const drops = {
    cursor: layer.querySelector('[data-drop="cursor"]'),
    'sel-start': layer.querySelector('[data-drop="sel-start"]'),
    'sel-end': layer.querySelector('[data-drop="sel-end"]'),
  };
  const menu = layer.querySelector('.cursor-menu');
  const pasteBox = layer.querySelector('.cursor-paste');
  const pasteInput = layer.querySelector('.cursor-paste-input');

  /** Last laid-out tip of each drop, in pane coordinates (tip = point under the caret). */
  const tips = { cursor: null, 'sel-start': null, 'sel-end': null };
  const st = { drag: null, menuOpen: false, menuAnchor: null, pasteOpen: false, pasteAnchor: null };
  let raf = 0;

  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; layout(); });
  }

  function metrics() {
    const pr = pane.getBoundingClientRect();
    const hr = host.hostEl.getBoundingClientRect();
    return { pr, ox: hr.left - pr.left, oy: hr.top - pr.top };
  }

  /** Visible position of a model position, in pane coordinates. null if scrolled out. */
  function locate(pos) {
    if (!pos) return null;
    const v = editor.getScrolledVisiblePosition(pos);
    if (!v || typeof v.top !== 'number') return null;
    const { pr, ox, oy } = metrics();
    const x = ox + v.left;
    const y = oy + v.top;
    if (y + v.height <= 0 || y >= pr.height) return null;
    return { x, y, h: v.height };
  }

  function placeDrop(el, tip) {
    el.style.transform = `translate3d(${(tip.x - TIP_X).toFixed(1)}px, ${(tip.y - TIP_Y).toFixed(1)}px, 0)`;
  }

  function hideDrop(kind) {
    tips[kind] = null;
    drops[kind].hidden = true;
    drops[kind].classList.remove('dragging');
  }

  function hideAllDrops() {
    hideDrop('cursor'); hideDrop('sel-start'); hideDrop('sel-end');
  }

  function positionMenu(anchor) {
    const pr = pane.getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    if (!mw) return;
    let left = anchor.x - mw / 2;
    left = Math.max(8, Math.min(pr.width - mw - 8, left));
    let top = anchor.top - mh - 12;
    if (top < 8) top = anchor.bottom + 8; // not enough room above → drop below
    top = Math.min(top, pr.height - mh - 8);
    menu.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  function openMenuFor(kind) {
    const tip = tips[kind];
    if (!tip) return;
    st.menuOpen = true;
    st.menuAnchor = { x: tip.x, top: tip.y - tip.h, bottom: tip.y + DROP_H - 6, kind };
    menu.hidden = false;
    positionMenu(st.menuAnchor);
    // second pass once measured (offsetWidth is 0 until unhidden)
    positionMenu(st.menuAnchor);
  }

  function closeMenu() {
    if (!st.menuOpen) return;
    st.menuOpen = false;
    st.menuAnchor = null;
    menu.hidden = true;
  }

  function closePaste() {
    if (!st.pasteOpen) return;
    st.pasteOpen = false;
    pasteBox.hidden = true;
  }

  /* ------------------------------ layout ------------------------------ */

  function layout() {
    const model = editor.getModel();
    const sel = editor.getSelection();
    const focused = editor.hasTextFocus() || !!st.drag;
    if (!model || !sel || !(focused || st.menuOpen || st.pasteOpen)) {
      hideAllDrops();
      if (!st.menuOpen) hideMenuIfBlurred();
      if (!st.pasteOpen) closePaste();
      return;
    }

    if (sel.isEmpty()) {
      const c = locate(sel.getPosition());
      if (c) {
        const tip = { x: c.x, y: c.y + c.h - 1, h: c.h };
        tips.cursor = tip;
        drops.cursor.hidden = false;
        placeDrop(drops.cursor, tip);
      } else hideDrop('cursor');
      hideDrop('sel-start');
      hideDrop('sel-end');
    } else {
      hideDrop('cursor');
      const a = locate(sel.getStartPosition());
      const b = locate(sel.getEndPosition());
      if (a) {
        const tip = { x: a.x, y: a.y + a.h - 1, h: a.h };
        tips['sel-start'] = tip;
        drops['sel-start'].hidden = false;
        placeDrop(drops['sel-start'], tip);
      } else hideDrop('sel-start');
      if (b) {
        const tip = { x: b.x, y: b.y + b.h - 1, h: b.h };
        tips['sel-end'] = tip;
        drops['sel-end'].hidden = false;
        placeDrop(drops['sel-end'], tip);
      } else hideDrop('sel-end');
    }

    // menu / paste box follow the caret when the editor scrolls
    if (st.menuOpen) {
      const anchor = anchorFromTips();
      if (anchor) { st.menuAnchor = anchor; positionMenu(anchor); }
      else closeMenu();
    }
    if (st.pasteOpen) positionPaste();
  }

  function hideMenuIfBlurred() {
    if (st.menuOpen) closeMenu();
  }

  function anchorFromTips() {
    const kind = st.menuAnchor?.kind;
    const tip = kind ? tips[kind] : null;
    if (!tip) return null;
    return { x: tip.x, top: tip.y - tip.h, bottom: tip.y + DROP_H - 6, kind };
  }

  /* ------------------------------ dragging ------------------------------ */

  function setRange(a, b) {
    const aFirst = a.lineNumber < b.lineNumber || (a.lineNumber === b.lineNumber && a.column <= b.column);
    const s = aFirst ? a : b;
    const e = aFirst ? b : a;
    editor.setSelection({ startLineNumber: s.lineNumber, startColumn: s.column, endLineNumber: e.lineNumber, endColumn: e.column });
  }

  function applyDrag(d, pos) {
    try {
      if (d.kind === 'cursor') editor.setPosition(pos);
      else if (d.kind === 'sel-start') setRange(pos, d.anchor);
      else setRange(d.anchor, pos);
    } catch (err) { /* selection can be rejected mid-transaction */ }
  }

  function bindDrop(el, kind) {
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const tip = tips[kind];
      if (!tip) return;
      e.preventDefault();
      e.stopPropagation();
      const pr = pane.getBoundingClientRect();
      try { el.setPointerCapture(e.pointerId); } catch { /* */ }
      el.classList.add('dragging');
      closeMenu();
      closePaste();
      const sel = editor.getSelection();
      st.drag = {
        kind, pointerId: e.pointerId, el,
        sx: e.clientX, sy: e.clientY,
        tx: pr.left + tip.x, ty: pr.top + tip.y,
        moved: false,
        anchor: kind === 'cursor' ? null
          : (kind === 'sel-start' ? sel.getEndPosition() : sel.getStartPosition()),
      };
    });

    el.addEventListener('pointermove', (e) => {
      const d = st.drag;
      if (!d || d.pointerId !== e.pointerId) return;
      e.preventDefault();
      const dx = e.clientX - d.sx;
      const dy = e.clientY - d.sy;
      if (!d.moved && dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) return;
      d.moved = true;
      const lh = lineHeight();
      // translate the finger delta into "caret line" space (the tip hangs right under the line).
      // Monaco hit-tests with document.elementFromPoint, so let pointer events pass through our
      // own overlay for the duration of the lookup — otherwise the drop would hit itself.
      layer.classList.add('hitpass');
      let target = null;
      try { target = editor.getTargetAtClientPoint(d.tx + dx, d.ty + dy - lh * 0.5); } catch { target = null; }
      layer.classList.remove('hitpass');
      const pos = target && target.position;
      if (!pos) return;
      applyDrag(d, pos);
    });

    const finish = (e, cancelled) => {
      const d = st.drag;
      if (!d || d.pointerId !== e.pointerId) return;
      st.drag = null;
      d.el.classList.remove('dragging');
      try { d.el.releasePointerCapture(e.pointerId); } catch { /* */ }
      if (!cancelled && !d.moved) {
        openMenuFor(kind);
      } else {
        editor.focus();
      }
      schedule();
    };
    el.addEventListener('pointerup', (e) => finish(e, false));
    el.addEventListener('pointercancel', (e) => finish(e, true));
  }

  function lineHeight() {
    try {
      const opt = monaco.editor.EditorOption && monaco.editor.EditorOption.lineHeight;
      const v = opt !== undefined ? editor.getOption(opt) : 0;
      return v || 22;
    } catch { return 22; }
  }

  bindDrop(drops.cursor, 'cursor');
  bindDrop(drops['sel-start'], 'sel-start');
  bindDrop(drops['sel-end'], 'sel-end');

  /* ------------------------------ actions ------------------------------ */

  function lineRange(model, lineNo) {
    const last = model.getLineCount();
    if (lineNo < last) return new monaco.Range(lineNo, 1, lineNo + 1, 1);
    return new monaco.Range(lineNo, 1, lineNo, model.getLineMaxColumn(lineNo));
  }

  function insertPasted(text) {
    if (typeof text !== 'string' || !text) { toast('剪贴板是空的', { duration: 1400 }); return; }
    const sel = editor.getSelection();
    editor.executeEdits('cursor-menu', [{ range: sel, text, forceMoveMarkers: true }]);
    editor.focus();
    closeMenu(); closePaste();
    toast('已粘贴', { duration: 1200 });
    schedule();
  }

  async function doPaste() {
    let text = null;
    try {
      if (navigator.clipboard && navigator.clipboard.readText) text = await navigator.clipboard.readText();
    } catch { text = null; }
    if (typeof text === 'string') {
      if (!text) { toast('剪贴板是空的', { duration: 1400 }); closeMenu(); editor.focus(); return; }
      insertPasted(text);
      return;
    }
    // Clipboard API blocked (some WebViews): let the user long-press paste into a real textarea.
    openPasteBox();
  }

  function positionPaste() {
    const pr = pane.getBoundingClientRect();
    const w = pasteBox.offsetWidth || 280;
    const h = pasteBox.offsetHeight || 130;
    const a = st.pasteAnchor;
    const cx = a ? a.x : pr.width / 2;
    let left = Math.max(8, Math.min(pr.width - w - 8, cx - w / 2));
    let top = a ? a.top - h - 12 : 16;
    if (top < 8) top = a ? a.bottom + 8 : 16;
    top = Math.max(8, Math.min(pr.height - h - 8, top));
    pasteBox.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  function openPasteBox() {
    st.pasteAnchor = st.menuAnchor;
    closeMenu();
    st.pasteOpen = true;
    pasteBox.hidden = false;
    pasteInput.value = '';
    positionPaste();
    positionPaste(); // second pass once the browser has measured the box
    setTimeout(() => { try { pasteInput.focus({ preventScroll: true }); } catch { pasteInput.focus(); } }, 30);
  }

  async function runAction(id) {
    const model = editor.getModel();
    if (!model) return;
    const sel = editor.getSelection();
    if (id === 'copy') {
      const empty = sel.isEmpty();
      const range = empty ? lineRange(model, sel.startLineNumber) : sel;
      const ok = await copyText(model.getValueInRange(range));
      toast(ok ? (empty ? '已复制当前行' : '已复制') : '复制失败', { duration: 1300 });
    } else if (id === 'cut') {
      const empty = sel.isEmpty();
      const range = empty ? lineRange(model, sel.startLineNumber) : sel;
      const ok = await copyText(model.getValueInRange(range));
      editor.executeEdits('cursor-menu', [{ range, text: '', forceMoveMarkers: true }]);
      toast(ok ? '已剪切' : '已剪切（写入剪贴板失败）', { duration: 1300 });
    } else if (id === 'paste') {
      await doPaste();
      return;
    } else if (id === 'all') {
      const lastLine = model.getLineCount();
      editor.setSelection({ startLineNumber: 1, startColumn: 1, endLineNumber: lastLine, endColumn: model.getLineMaxColumn(lastLine) });
      toast('已全选', { duration: 1100 });
    } else if (id === 'undo') {
      editor.trigger('cursor-menu', 'undo', null);
    } else if (id === 'redo') {
      editor.trigger('cursor-menu', 'redo', null);
    } else if (id === 'format') {
      let ok = false;
      try { ok = await host.format?.(); } catch { ok = false; }
      toast(ok ? '已格式化' : '当前语言不支持格式化', { duration: 1300 });
      if (!ok) { closeMenu(); editor.focus(); schedule(); return; }
    }
    closeMenu();
    editor.focus();
    schedule();
  }

  // Keep the hidden textarea focused while pressing menu buttons so the soft keyboard stays up.
  menu.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
  menu.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    e.preventDefault();
    runAction(btn.dataset.act);
  });
  pasteBox.addEventListener('click', (e) => {
    if (e.target.closest('.cp-ok')) { insertPasted(pasteInput.value); }
    else if (e.target.closest('.cp-cancel')) { closePaste(); editor.focus(); schedule(); }
  });
  layer.addEventListener('contextmenu', (e) => e.preventDefault());

  // Close the bubble when the user touches anywhere outside of it.
  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    if (t && t.closest && (t.closest('.cursor-menu') || t.closest('.cursor-paste') || t.closest('.cursor-drop'))) return;
    closeMenu();
    if (st.pasteOpen) { closePaste(); }
  }, true);

  editor.onDidChangeCursorSelection(() => schedule());
  editor.onDidScrollChange(() => schedule());
  editor.onDidFocusEditorText(() => schedule());
  editor.onDidBlurEditorText(() => schedule());
  editor.onDidLayoutChange(() => schedule());
  editor.onDidChangeModel(() => { closeMenu(); closePaste(); schedule(); });
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', () => setTimeout(schedule, 250));

  const api = { schedule, layout, closeMenu, closePaste, openMenuFor, st, tips };
  host.mobileCursor = api;
  schedule();
  return api;
}