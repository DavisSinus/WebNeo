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
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_DIST = 34;

export function attachMobileCursor(host) {
  const editor = host?.editor;
  const monaco = host?.monaco;
  const pane = host?.hostEl?.parentElement;
  if (!editor || !monaco || !pane) return null;

  const layer = document.createElement('div');
  layer.className = 'cursor-layer';
  layer.id = 'cursorLayer';
  const dropHtml = (kind) => `<div class="cursor-drop" data-drop="${kind}" hidden><span class="cursor-hit"></span>${DROP_SVG}</div>`;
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
  const st = { drag: null, menuOpen: false, menuAnchor: null, pasteOpen: false, pasteAnchor: null, lastTap: null };
  let raf = 0;
  let dragRaf = 0;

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

  function setDrop(kind, tip) {
    if (!tip) { hideDrop(kind); return; }
    tips[kind] = tip;
    drops[kind].hidden = false;
    placeDrop(drops[kind], tip);
  }

  /**
   * When both selection handles sit on the same line and are close (e.g. a
   * one-character selection), their 44px touch targets overlap. Split the hit
   * areas at the midpoint so the handle underneath stays easy to grab.
   */
  function splitSelectionHits() {
    const hitA = drops['sel-start'].querySelector('.cursor-hit');
    const hitB = drops['sel-end'].querySelector('.cursor-hit');
    const a = tips['sel-start'];
    const b = tips['sel-end'];
    if (hitA && hitB && a && b && !drops['sel-start'].hidden && !drops['sel-end'].hidden
        && Math.abs(a.y - b.y) < 6) {
      const d = b.x - a.x;
      if (d >= 0 && d < 44) {
        const cut = Math.max(0, 22 - d / 2).toFixed(1);
        hitA.style.clipPath = `inset(0 ${cut}px 0 0)`;
        hitB.style.clipPath = `inset(0 0 0 ${cut}px)`;
        return;
      }
    }
    if (hitA) hitA.style.clipPath = '';
    if (hitB) hitB.style.clipPath = '';
  }

  /**
   * Double-tap on the caret teardrop: select the word at the caret (checking
   * the character on either side when the caret sits on its edge). On a
   * whitespace-only/punctuation-only position, fall back to the line's text.
   */
  function selectWordOrLine(pos) {
    const model = editor.getModel();
    if (!model || !pos) return false;
    const lineNo = pos.lineNumber;
    const maxCol = model.getLineMaxColumn(lineNo);
    const probes = [pos];
    if (pos.column > 1) probes.push({ lineNumber: lineNo, column: pos.column - 1 });
    if (pos.column < maxCol) probes.push({ lineNumber: lineNo, column: pos.column + 1 });
    for (const p of probes) {
      const w = model.getWordAtPosition(p);
      if (w && w.word) {
        editor.setSelection({ startLineNumber: lineNo, startColumn: w.startColumn, endLineNumber: lineNo, endColumn: w.endColumn });
        return true;
      }
    }
    const text = model.getLineContent(lineNo);
    const first = /\S/.exec(text);
    if (!first) return false;
    editor.setSelection({ startLineNumber: lineNo, startColumn: first.index + 1, endLineNumber: lineNo, endColumn: maxCol });
    return true;
  }

  /** Double-tap on a selection handle expands the selection to full line(s). */
  function selectForDoubleTap(kind) {
    const model = editor.getModel();
    const sel = editor.getSelection();
    if (!model || !sel) return;
    closeMenu();
    closePaste();
    if (kind === 'cursor') {
      selectWordOrLine(sel.getPosition());
    } else if (!sel.isEmpty()) {
      let endLine = sel.endLineNumber;
      if (endLine > sel.startLineNumber && sel.endColumn === 1) endLine -= 1;
      editor.setSelection({
        startLineNumber: sel.startLineNumber, startColumn: 1,
        endLineNumber: endLine, endColumn: model.getLineMaxColumn(endLine),
      });
    } else {
      selectWordOrLine(kind === 'sel-start' ? sel.getStartPosition() : sel.getEndPosition());
    }
    editor.focus();
    schedule();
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
    const drag = st.drag;
    const focused = editor.hasTextFocus() || !!drag;
    if (!model || !sel || !(focused || st.menuOpen || st.pasteOpen)) {
      hideAllDrops();
      if (!st.menuOpen) hideMenuIfBlurred();
      if (!st.pasteOpen) closePaste();
      return;
    }

    const tipOf = (c) => c ? { x: c.x, y: c.y + c.h - 1, h: c.h } : null;

    if (drag && drag.kind !== 'cursor') {
      // Dragging a selection handle: the grabbed teardrop follows the finger
      // 1:1 while the other handle stays pinned to the anchor endpoint — even
      // after the selection crosses its anchor (model start/end swap).
      hideDrop('cursor');
      const other = drag.kind === 'sel-start' ? 'sel-end' : 'sel-start';
      setDrop(drag.kind, drag.tip);
      if (sel.isEmpty()) hideDrop(other);
      else setDrop(other, tipOf(locate(drag.anchor)));
    } else if (sel.isEmpty()) {
      setDrop('cursor', tipOf(locate(sel.getPosition())));
      hideDrop('sel-start');
      hideDrop('sel-end');
    } else {
      hideDrop('cursor');
      setDrop('sel-start', tipOf(locate(sel.getStartPosition())));
      setDrop('sel-end', tipOf(locate(sel.getEndPosition())));
    }

    // Dragging the caret handle itself: keep the teardrop under the finger.
    if (drag && drag.kind === 'cursor') setDrop('cursor', drag.tip);

    splitSelectionHits();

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

  function applyDrag(d, pos) {
    try {
      const sel = editor.getSelection();
      if (!sel) return;
      let s = pos;
      let e = pos;
      if (d.kind === 'sel-start') { s = pos; e = d.anchor; }
      else if (d.kind === 'sel-end') { s = d.anchor; e = pos; }
      if (d.kind !== 'cursor') {
        const sFirst = s.lineNumber < e.lineNumber || (s.lineNumber === e.lineNumber && s.column <= e.column);
        if (!sFirst) { const t = s; s = e; e = t; }
      }
      if (sel.startLineNumber === s.lineNumber && sel.startColumn === s.column
          && sel.endLineNumber === e.lineNumber && sel.endColumn === e.column) return;
      editor.setSelection({
        startLineNumber: s.lineNumber, startColumn: s.column,
        endLineNumber: e.lineNumber, endColumn: e.column,
      });
    } catch (err) { /* selection can be rejected mid-transaction */ }
  }

  function dragGeometry(el, kind, pointerId, sx, sy, tip, anchor) {
    const pr = pane.getBoundingClientRect();
    const hr = host.hostEl.getBoundingClientRect();
    const lh = lineHeight();
    let li = null;
    try { li = editor.getLayoutInfo ? editor.getLayoutInfo() : null; } catch { /* */ }
    const cl = li && typeof li.contentLeft === 'number' ? li.contentLeft : 48;
    const cw = li && typeof li.contentWidth === 'number'
      ? li.contentWidth : Math.max(40, hr.width - cl - 12);
    const ox = hr.left - pr.left;
    const oy = hr.top - pr.top;
    return {
      kind, pointerId, el, sx, sy, clientX: sx, clientY: sy,
      pr, hr, lh, ox, oy, cl, cw, li,
      // Visual tip may roam over the full text viewport; the selection target
      // is derived by stepping half a line up from it.
      minX: ox + cl + 1,
      maxX: ox + cl + Math.max(20, cw - 2),
      minY: oy + lh * 0.5 + 2,
      maxY: oy + Math.max(lh, hr.height - 4),
      tip0: { x: tip.x, y: tip.y, h: tip.h || lh },
      tip: { x: tip.x, y: tip.y, h: tip.h || lh },
      moved: false,
      anchor,
      captureEl: null,
    };
  }

  function updateDragTip(d) {
    const x = d.tip0.x + (d.clientX - d.sx);
    const y = d.tip0.y + (d.clientY - d.sy);
    d.tip = {
      x: Math.max(d.minX, Math.min(d.maxX, x)),
      y: Math.max(d.minY, Math.min(d.maxY, y)),
      h: d.tip0.h,
    };
  }

  /** Native-input style edge scrolling while a caret/selection handle is held near an edge. */
  function autoScroll(d) {
    const zoneV = Math.max(30, d.lh * 1.6);
    const zoneH = 32;
    let vx = 0;
    let vy = 0;
    const cy = d.clientY;
    const cx = d.clientX;
    const maxV = Math.max(7, d.lh * 0.9);
    if (cy < d.hr.top + zoneV) {
      const f = Math.min(1, (d.hr.top + zoneV - cy) / zoneV);
      vy = -maxV * f * f;
    } else if (cy > d.hr.bottom - zoneV) {
      const f = Math.min(1, (cy - (d.hr.bottom - zoneV)) / zoneV);
      vy = maxV * f * f;
    }
    const leftEdge = d.hr.left + d.cl + zoneH;
    const rightEdge = d.hr.left + d.cl + d.cw - zoneH;
    const maxH = Math.max(5, d.lh * 0.45);
    if (cx < leftEdge) {
      const f = Math.min(1, (leftEdge - cx) / zoneH);
      vx = -maxH * f * f;
    } else if (cx > rightEdge) {
      const f = Math.min(1, (cx - rightEdge) / zoneH);
      vx = maxH * f * f;
    }
    if (!vx && !vy) return;
    try {
      let li = d.li;
      if (!li) { li = editor.getLayoutInfo ? editor.getLayoutInfo() : null; d.li = li; }
      const curLeft = editor.getScrollLeft();
      const curTop = editor.getScrollTop();
      const maxLeft = Math.max(0, editor.getScrollWidth() - (li ? li.width : d.hr.width));
      const maxTop = Math.max(0, editor.getScrollHeight() - (li ? li.height : d.hr.height));
      const nextLeft = Math.max(0, Math.min(maxLeft, curLeft + vx));
      const nextTop = Math.max(0, Math.min(maxTop, curTop + vy));
      if (Math.abs(nextTop - curTop) > 0.05) editor.setScrollTop(nextTop);
      if (Math.abs(nextLeft - curLeft) > 0.05) editor.setScrollLeft(nextLeft);
    } catch { /* scrolling is best-effort */ }
  }

  function dragTick() {
    dragRaf = 0;
    const d = st.drag;
    if (!d) return;
    dragRaf = requestAnimationFrame(dragTick);
    if (!d.moved) return;
    autoScroll(d);
    // The teardrop tip hangs just under the line; aim half a line above it so
    // the first frame stays on the current character/line (no initial jump).
    const x = d.pr.left + d.tip.x;
    const y = d.pr.top + d.tip.y - d.lh * 0.5;
    let target = null;
    // Monaco hit-tests the DOM under this point; let it pass through our overlay
    // once per animation frame (not once per raw pointermove).
    layer.classList.add('hitpass');
    try { target = editor.getTargetAtClientPoint(x, y); } catch { target = null; }
    finally { layer.classList.remove('hitpass'); }
    const pos = target && target.position;
    if (pos) applyDrag(d, pos);
  }

  function bindDrop(el, kind) {
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const tip = tips[kind];
      if (!tip) return;
      const now = performance.now();
      const last = st.lastTap;
      if (last && last.kind === kind && now - last.time <= DOUBLE_TAP_MS
          && Math.abs(e.clientX - last.x) <= DOUBLE_TAP_DIST
          && Math.abs(e.clientY - last.y) <= DOUBLE_TAP_DIST) {
        e.preventDefault();
        e.stopPropagation();
        st.lastTap = null;
        selectForDoubleTap(kind);
        return;
      }
      st.lastTap = null;
      e.preventDefault();
      e.stopPropagation();
      const sel = editor.getSelection();
      const d = dragGeometry(el, kind, e.pointerId, e.clientX, e.clientY, tip,
        kind === 'cursor' ? null
          : (kind === 'sel-start' ? sel.getEndPosition() : sel.getStartPosition()));
      const captureEl = e.target && e.target.setPointerCapture ? e.target : el;
      try { captureEl.setPointerCapture(e.pointerId); d.captureEl = captureEl; } catch { /* */ }
      st.drag = d;
      el.classList.add('dragging');
      closeMenu();
      closePaste();
      if (!dragRaf) dragRaf = requestAnimationFrame(dragTick);
    });

    el.addEventListener('pointermove', (e) => {
      const d = st.drag;
      if (!d || d.pointerId !== e.pointerId) return;
      e.preventDefault();
      d.clientX = e.clientX;
      d.clientY = e.clientY;
      const dx = e.clientX - d.sx;
      const dy = e.clientY - d.sy;
      if (!d.moved && dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) return;
      d.moved = true;
      updateDragTip(d);
      // Follow the finger at event rate (transform only); text hit-testing runs
      // once per animation frame in dragTick.
      placeDrop(d.el, d.tip);
    });

    const finish = (e, cancelled) => {
      const d = st.drag;
      if (!d || d.pointerId !== e.pointerId) return;
      st.drag = null;
      if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
      d.el.classList.remove('dragging');
      try { (d.captureEl || d.el).releasePointerCapture(e.pointerId); } catch { /* */ }
      if (!cancelled && !d.moved) {
        openMenuFor(kind);
        st.lastTap = { kind, time: performance.now(), x: e.clientX, y: e.clientY };
      } else {
        st.lastTap = null;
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
    st.lastTap = null;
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