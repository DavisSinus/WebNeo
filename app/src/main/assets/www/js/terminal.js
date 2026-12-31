// WebNeo · native host terminal page
// -----------------------------------------------------------------------------
// A dedicated, full-screen terminal UI over the native host shell's APIs:
//   term.create / term.write / term.resize / term.kill / term.list
//   + 'term.data' / 'term.exit' events
//   port.forward / port.list / port.remove
//   lifecycle.keepAlive
// Multiple independent shell sessions are kept as tabs and can be switched,
// created and closed without killing the other sessions. Only available when
// Host.native === true (WebNeo Android native shell).
import { Host } from './host.js';
import { icon } from './icons.js';
import { toast, promptDialog } from './ui.js';

const MAX_SESSIONS = 8;
const MAX_BUFFER = 200 * 1024;

const state = {
  sessions: [], // { id, title, cwd, pty, cols, rows, buffer, alive, exitCode, unread }
  activeId: null,
  cwd: '',
  forwards: [],
  keepAlive: false,
  open: false,
  seq: 1,
  creating: false,
  error: '',
  subs: [],
};
let els = null;

// CSI / OSC / DCS / SOS / PM / APC + two-byte escapes, then any stray control characters.
const ANSI_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*(?:\x1b\\)|[@-_])/g;
const CTRL_RE = /[\x00-\x08\x0b-\x1f\x7f]/g;

function stripAnsi(s) {
  return String(s || '')
    .replace(ANSI_RE, '')
    .replace(/\r\n?/g, '\n')
    .replace(CTRL_RE, '');
}

function activeSession() {
  return state.sessions.find((s) => s.id === state.activeId) || null;
}

function ensureDom() {
  if (els) return els;
  const page = document.getElementById('terminalPage');
  if (!page) return null;
  els = {
    page,
    back: document.getElementById('terminalBack'),
    tabs: document.getElementById('termTabs'),
    fwd: document.getElementById('termFwd'),
    out: document.getElementById('termOut'),
    status: document.getElementById('termStatus'),
    stageTitle: document.getElementById('termStageTitle'),
    cwd: document.getElementById('termCwd'),
    clearBtn: document.getElementById('termClearBtn'),
    closeSessionBtn: document.getElementById('termCloseSessionBtn'),
    portBtn: document.getElementById('termPortBtn'),
    keepBtn: document.getElementById('termKeepBtn'),
    keys: page.querySelector('.term-keys'),
    form: document.getElementById('termForm'),
    input: document.getElementById('termInput'),
    sendBtn: document.getElementById('termSendBtn'),
  };
  if (els.back) els.back.innerHTML = icon('arrow_back');
  if (els.portBtn) els.portBtn.innerHTML = icon('link');
  if (els.keepBtn) els.keepBtn.innerHTML = icon('bolt');
  if (els.clearBtn) els.clearBtn.innerHTML = icon('cleaning_services');
  if (els.closeSessionBtn) els.closeSessionBtn.innerHTML = icon('close');

  els.back?.addEventListener('click', closeTerminalSheet);
  els.portBtn?.addEventListener('click', forwardPort);
  els.keepBtn?.addEventListener('click', toggleKeepAlive);
  els.clearBtn?.addEventListener('click', clearActive);
  els.closeSessionBtn?.addEventListener('click', () => {
    if (state.activeId) closeSession(state.activeId);
  });

  els.tabs?.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('.term-tab-close');
    if (closeBtn) { closeSession(closeBtn.dataset.closeId); return; }
    const addBtn = e.target.closest('.term-tab-add');
    if (addBtn) { createSession({ focus: true }); return; }
    const tab = e.target.closest('.term-tab');
    if (tab) setActive(tab.dataset.id);
  });
  els.tabs?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const tab = e.target.closest('.term-tab');
    if (!tab || e.target.closest('.term-tab-close')) return;
    e.preventDefault();
    setActive(tab.dataset.id);
  });

  els.keys?.addEventListener('click', (e) => {
    const keyBtn = e.target.closest('[data-key]');
    if (!keyBtn) return;
    sendRaw(decodeKey(keyBtn.dataset.key));
  });

  els.form?.addEventListener('submit', (e) => {
    e.preventDefault();
    submitLine();
  });
  els.input?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitLine(); }
  });
  return els;
}

// data-key holds JSON-escaped sequences like "\u0003"; decode only strict hex escapes
function decodeKey(raw) {
  if (!raw) return '';
  if (raw.startsWith('\\u')) {
    const hex = raw.slice(2);
    if (!/^[0-9a-fA-F]{1,4}$/.test(hex)) return '';
    const code = parseInt(hex, 16);
    return Number.isFinite(code) ? String.fromCharCode(code) : '';
  }
  return raw;
}

function makeSession(rec, opts = {}) {
  return {
    id: rec.id,
    title: opts.title || `终端 ${state.seq++}`,
    cwd: rec.cwd || '',
    pty: !!rec.pty,
    cols: rec.cols || 80,
    rows: rec.rows || 24,
    buffer: opts.buffer || '',
    alive: opts.alive !== false,
    exitCode: null,
    unread: false,
  };
}

function renderTabs() {
  if (!els) return;
  const frag = document.createDocumentFragment();
  for (const s of state.sessions) {
    const active = s.id === state.activeId;
    const tab = document.createElement('div');
    tab.className = 'term-tab' + (active ? ' active' : '') + (s.alive ? '' : ' dead') + (s.unread && !active ? ' unread' : '');
    tab.dataset.id = s.id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = 0;

    const dot = document.createElement('span');
    dot.className = 'term-tab-dot';
    dot.setAttribute('aria-hidden', 'true');
    tab.appendChild(dot);

    const label = document.createElement('span');
    label.className = 'term-tab-label';
    label.textContent = s.title;
    tab.appendChild(label);

    if (!s.alive) {
      const st = document.createElement('span');
      st.className = 'term-tab-state';
      st.textContent = '已结束';
      tab.appendChild(st);
    }

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'term-tab-close';
    close.dataset.closeId = s.id;
    close.setAttribute('aria-label', `关闭 ${s.title}`);
    close.textContent = '×';
    tab.appendChild(close);
    frag.appendChild(tab);
  }
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'term-tab-add';
  add.dataset.act = 'new';
  add.setAttribute('aria-label', '新建终端会话');
  add.innerHTML = `${icon('add')}<span>新会话</span>`;
  frag.appendChild(add);
  els.tabs.innerHTML = '';
  els.tabs.appendChild(frag);
}

function renderActive({ forceScroll = false } = {}) {
  if (!els) return;
  const s = activeSession();
  if (s) {
    els.stageTitle.textContent = s.title;
    els.cwd.textContent = s.cwd || '工作区';
    els.cwd.title = s.cwd || '';
    els.status.className = 'term-status ' + (s.alive ? 'on' : 'off');
    els.out.classList.remove('is-empty');

    const atBottom = els.out.scrollHeight - els.out.scrollTop - els.out.clientHeight < 48;
    els.out.textContent = stripAnsi(s.buffer);
    if (forceScroll || atBottom) els.out.scrollTop = els.out.scrollHeight;

    els.input.disabled = !s.alive;
    els.sendBtn.disabled = !s.alive;
    els.input.placeholder = s.alive
      ? '输入命令，回车执行（如 ls、cd ..）'
      : '会话已结束，点击「+ 新会话」继续';
    els.clearBtn.disabled = false;
    els.closeSessionBtn.disabled = false;
  } else {
    els.stageTitle.textContent = '暂无会话';
    els.cwd.textContent = '';
    els.cwd.title = '';
    els.status.className = 'term-status off';
    els.out.classList.add('is-empty');
    els.out.textContent = state.error || (Host.native
      ? '暂无终端会话\n点击上方「+ 新会话」创建一个终端会话。'
      : '终端仅在 WebNeo Android 原生外壳内可用。');
    els.input.disabled = true;
    els.sendBtn.disabled = true;
    els.input.placeholder = '请先新建会话';
    els.clearBtn.disabled = true;
    els.closeSessionBtn.disabled = true;
  }
}

let renderTimer = 0;
function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = 0; renderActive(); }, 33);
}

function appendTo(s, text, cls = '') {
  if (!s) return;
  const clean = stripAnsi(text);
  if (!clean) return;
  let prefix = '';
  if (s.buffer && !s.buffer.endsWith('\n')) prefix = '\n';
  if (cls === 'sys') prefix += '[宿主] ';
  else if (cls === 'err') prefix += '[错误] ';
  s.buffer += prefix + clean;
  if (s.buffer.length > MAX_BUFFER) s.buffer = s.buffer.slice(s.buffer.length - MAX_BUFFER);
  if (state.activeId === s.id) scheduleRender();
  else if (!s.unread) { s.unread = true; renderTabs(); }
}

function setActive(id, { focus = false } = {}) {
  const s = state.sessions.find((x) => x.id === id);
  if (!s) return;
  state.activeId = id;
  s.unread = false;
  if (s.cwd) state.cwd = s.cwd;
  renderTabs();
  renderActive({ forceScroll: true });
  if (focus && s.alive && els) setTimeout(() => { if (state.open) els.input.focus(); }, 40);
}

async function createSession({ focus = true } = {}) {
  if (!Host.native) { toast('当前环境没有原生宿主', { type: 'error' }); return null; }
  if (state.creating) return null;
  if (state.sessions.filter((s) => s.alive).length >= MAX_SESSIONS) {
    toast(`最多同时开启 ${MAX_SESSIONS} 个终端会话`, { type: 'error', duration: 2000 });
    return null;
  }
  if (!ensureDom()) return null;
  state.creating = true;
  try {
    const cur = activeSession();
    const cwd = (cur && cur.alive ? cur.cwd : state.cwd) || '';
    const rec = await Host.term.create({ cwd, cols: 80, rows: 24 });
    if (!rec || !rec.id) throw new Error('宿主未返回会话 ID');
    const s = makeSession(rec, {
      buffer: `[宿主] 终端已连接（${rec.id}${rec.pty ? ' · PTY' : ' · 行模式，无 PTY'}）\n`
        + `[宿主] 工作目录：${rec.cwd || '工作区'}\n`,
    });
    state.error = '';
    state.sessions.push(s);
    setActive(s.id, { focus });
    return s;
  } catch (e) {
    const msg = '无法创建终端：' + (e.message || e);
    toast(msg, { type: 'error', duration: 2400 });
    if (state.sessions.length) appendTo(activeSession(), msg + '\n', 'err');
    else { state.error = msg; renderActive(); }
    return null;
  } finally {
    state.creating = false;
  }
}

async function closeSession(id) {
  const idx = state.sessions.findIndex((s) => s.id === id);
  if (idx < 0) return;
  const [s] = state.sessions.splice(idx, 1);
  if (state.activeId === id) {
    const next = state.sessions[Math.min(idx, state.sessions.length - 1)];
    state.activeId = next ? next.id : null;
    if (next) {
      next.unread = false;
      if (next.cwd) state.cwd = next.cwd;
    }
  }
  renderTabs();
  renderActive({ forceScroll: true });
  try { await Host.term.kill(s.id); } catch { /* already gone */ }
  s.alive = false;
}

function clearActive() {
  const s = activeSession();
  if (!s) return;
  s.buffer = '';
  renderActive({ forceScroll: true });
}

async function reconcileSessions() {
  let list = [];
  try {
    const r = await Host.term.list();
    list = Array.isArray(r) ? r : [];
  } catch { return; } // transient host error: keep known sessions instead of marking them dead
  const live = new Map(list.filter((r) => r && r.id).map((r) => [r.id, r]));

  for (const s of state.sessions) {
    if (s.alive && !live.has(s.id)) {
      s.alive = false;
      s.exitCode = s.exitCode == null ? -1 : s.exitCode;
      appendTo(s, '会话已结束（进程已不存在）', 'sys');
    }
  }
  for (const rec of list) {
    if (!rec || !rec.id || state.sessions.some((s) => s.id === rec.id)) continue;
    state.sessions.push(makeSession(rec, {
      alive: rec.alive !== false,
      buffer: `[宿主] 已接管终端会话（${rec.id}）\n[宿主] 工作目录：${rec.cwd || '工作区'}\n`,
    }));
  }
}

function ensureSubs() {
  if (state.subs.length) return;
  state.subs.push(Host.on('term.data', (ev) => {
    const s = state.sessions.find((x) => x.id === ev.id);
    if (!s) return;
    appendTo(s, ev.data || '');
  }));
  state.subs.push(Host.on('term.exit', (ev) => {
    const s = state.sessions.find((x) => x.id === ev.id);
    if (!s || !s.alive) return;
    s.alive = false;
    s.exitCode = ev.exitCode;
    appendTo(s, `[会话已结束 · 退出码 ${ev.exitCode}]`, 'sys');
    renderTabs();
    if (state.activeId === s.id) renderActive();
  }));
  state.subs.push(Host.on('lifecycle', (ev) => {
    if (!state.open) return;
    if (ev.state === 'pause' || ev.state === 'resume') return;
    if (ev.state === 'stop' || ev.state === 'destroy') appendTo(activeSession(), `[生命周期] ${ev.state}`, 'sys');
  }));
}

async function sendRaw(data) {
  let s = activeSession();
  if (!s || !s.alive) {
    s = await createSession({ focus: false });
    if (!s) return;
  }
  if (data === '\u0003') appendTo(s, '^C\n', 'cmd');
  try { await Host.term.write(s.id, data); }
  catch (e) { appendTo(s, '写入失败：' + (e.message || e) + '\n', 'err'); }
}

function submitLine() {
  if (!els) return;
  const s = activeSession();
  if (!s || !s.alive) {
    toast('当前会话已结束，请点击「+ 新会话」', { duration: 1600 });
    return;
  }
  const v = els.input.value;
  els.input.value = '';
  appendTo(s, `$ ${v}\n`, 'cmd');
  sendRaw(v + '\n');
  els.input.focus();
}

async function refreshForwards() {
  if (!Host.native) return;
  try { state.forwards = await Host.port.list() || []; } catch { state.forwards = []; }
  if (!els) return;
  els.fwd.innerHTML = '';
  for (const f of state.forwards) {
    const wrap = document.createElement('span');
    wrap.className = 'term-fwd-pill';
    const a = document.createElement('a');
    // dedicated virtual origin per forwarded port (served by the native WebView interceptor → loopback port)
    a.href = f.url || `https://p${f.localPort}.webneo.local/`;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = `${f.localPort} → ${f.targetHost}:${f.targetPort}`;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'term-fwd-rm';
    rm.textContent = '×';
    rm.title = '取消转发';
    rm.setAttribute('aria-label', `取消转发 ${f.localPort}`);
    rm.addEventListener('click', async () => {
      try { await Host.port.remove(f.id); toast('已取消端口转发', { duration: 1400 }); } catch (e) { toast(e.message || '取消失败', { type: 'error' }); }
      refreshForwards();
    });
    wrap.appendChild(a);
    wrap.appendChild(rm);
    els.fwd.appendChild(wrap);
  }
}

async function forwardPort() {
  const v = await promptDialog({
    title: '转发本机端口',
    label: '终端里启动的服务端口（1–65535）',
    value: '8080',
    placeholder: '8080',
    hint: '转发后可在预览 / WebNeo 中打开 https://p<本地端口>.webneo.local/ 访问；仅限 127.0.0.1 回环地址。',
    confirmText: '开始转发',
    validate: (val) => {
      const n = Number(val);
      if (!Number.isInteger(n) || n < 1 || n > 65535) return '请输入 1–65535 的端口号';
      return '';
    },
  });
  if (!v) return;
  try {
    const rec = await Host.port.forward(Number(v));
    toast(`已转发：本地 ${rec.localPort} → ${rec.targetHost}:${rec.targetPort}`, { type: 'success', duration: 2600 });
    refreshForwards();
  } catch (e) {
    toast('端口转发失败：' + (e.message || e), { type: 'error' });
  }
}

function syncKeepAliveUi() {
  if (!els) return;
  els.keepBtn.classList.toggle('on', state.keepAlive);
  els.keepBtn.setAttribute('aria-pressed', String(state.keepAlive));
}

async function toggleKeepAlive() {
  try {
    const next = !state.keepAlive;
    if (next) {
      // POST_NOTIFICATIONS is optional for the foreground service, ask politely first (API 33+)
      try {
        const st = await Host.perm.status();
        if (st && st.supported && st.supported.includes('notifications') && !st.notifications) {
          await Host.perm.request('notifications').catch(() => null);
        }
      } catch { /* ignore */ }
    }
    await Host.lifecycle.keepAlive(next, 'WebNeo 宿主运行中');
    state.keepAlive = next;
    syncKeepAliveUi();
    toast(next ? '已开启后台保活（前台服务）' : '已关闭后台保活', { duration: 1800 });
    if (next) refreshForwards();
  } catch (e) {
    toast('无法切换保活：' + (e.message || e), { type: 'error' });
  }
}

export async function openTerminalSheet() {
  if (!Host.native) { toast('终端只在 WebNeo Android 原生外壳内可用', { duration: 2200 }); return; }
  if (!ensureDom()) return;
  ensureSubs();
  state.open = true;
  state.error = '';
  clearTimeout(els.page._closeTimer);
  els.page.classList.remove('closing');
  els.page.classList.add('open');
  els.page.setAttribute('aria-hidden', 'false');

  await reconcileSessions();
  if (!state.sessions.some((s) => s.alive)) {
    // No live shell left (first open, or every tab exited): start clean with a fresh session.
    state.sessions = [];
    state.activeId = null;
    await createSession({ focus: false });
  } else {
    const cur = activeSession();
    if (!cur || !cur.alive) {
      const pick = state.sessions.find((s) => s.alive);
      if (pick) {
        state.activeId = pick.id;
        if (pick.cwd) state.cwd = pick.cwd;
      }
    }
  }
  const cur = activeSession();
  if (cur) cur.unread = false;
  renderTabs();
  renderActive({ forceScroll: true });

  try {
    const st = await Host.lifecycle.state();
    state.keepAlive = !!(st && st.keepAlive);
  } catch { /* ignore */ }
  syncKeepAliveUi();
  refreshForwards();

  setTimeout(() => {
    if (state.open && activeSession()?.alive) els.input.focus();
  }, 80);
}

export function closeTerminalSheet() {
  state.open = false;
  if (els) {
    els.input.blur();
    if (els.page.classList.contains('open')) {
      els.page.classList.remove('open');
      els.page.classList.add('closing');
      els.page.setAttribute('aria-hidden', 'true');
      clearTimeout(els.page._closeTimer);
      els.page._closeTimer = setTimeout(() => {
        els.page.classList.remove('closing');
        els.page._closeTimer = 0;
      }, 210);
    }
  }
}

/** Test / automation hook (same style as window.__webneoFit etc.). */
if (typeof window !== 'undefined') {
  window.__webneoTerminal = {
    // Test / automation hook: only panel controls. Never expose Host.proc/term/fs here —
    // a main-page script could otherwise bypass the terminal UI entirely.
    open: openTerminalSheet,
    close: closeTerminalSheet,
    state,
  };
}