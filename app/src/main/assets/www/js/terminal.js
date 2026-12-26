// WebNeo · native host terminal panel
// -----------------------------------------------------------------------------
// A thin UI over the native host shell's terminal / port-forward / lifecycle APIs:
//   term.create / term.write / term.kill  + 'term.data' / 'term.exit' events
//   port.forward / port.list / port.remove
//   lifecycle.keepAlive
// Only available when Host.native === true (WebNeo Android native shell).
import { Host } from './host.js';
import { icon } from './icons.js';
import { toast, promptDialog } from './ui.js';

const state = {
  sessionId: null,
  cwd: '',
  pty: false,
  buffer: '',
  forwards: [],
  keepAlive: false,
  open: false,
  started: false,
  subs: [],
};
let els = null;

const MAX_BUFFER = 200 * 1024;
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

function stripAnsi(s) {
  return String(s || '').replace(ANSI_RE, '');
}

function injectStyles() {
  if (document.getElementById('wnTermStyles')) return;
  const style = document.createElement('style');
  style.id = 'wnTermStyles';
  style.textContent = `
  .wn-term-overlay{position:fixed;inset:0;z-index:2400;display:none;background:rgba(6,16,28,.55);backdrop-filter:blur(3px)}
  .wn-term-overlay.open{display:flex;align-items:flex-end;justify-content:center}
  .wn-term-sheet{width:min(760px,100%);height:min(78vh,720px);max-height:88vh;background:#0d1b2a;color:#e3edf7;border-radius:20px 20px 0 0;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 -8px 32px rgba(0,0,0,.45);border:1px solid rgba(120,180,255,.18);border-bottom:none}
  .wn-term-head{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#11253a;border-bottom:1px solid rgba(120,180,255,.15);flex-wrap:wrap}
  .wn-term-title{display:flex;align-items:center;gap:6px;font-weight:600;font-size:14px}
  .wn-term-title svg{width:18px;height:18px;fill:currentColor}
  .wn-term-cwd{font-size:11px;opacity:.65;font-family:ui-monospace,Menlo,Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;flex:1;min-width:60px}
  .wn-term-btn{border:1px solid rgba(120,180,255,.28);background:rgba(120,180,255,.1);color:#e3edf7;border-radius:999px;padding:6px 11px;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap}
  .wn-term-btn:active{background:rgba(120,180,255,.26)}
  .wn-term-btn.on{background:#1e8fff;border-color:#1e8fff;color:#fff}
  .wn-term-btn.danger{border-color:rgba(255,120,120,.45);color:#ffb4b4}
  .wn-term-out{flex:1;margin:0;padding:12px;overflow:auto;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word;background:#0a1622;color:#d6e6f7;-webkit-user-select:text;user-select:text}
  .wn-term-out .sys{color:#7fb6ff}
  .wn-term-out .err{color:#ff9d9d}
  .wn-term-fwd{padding:6px 12px;font-size:11.5px;background:#0f2033;border-top:1px solid rgba(120,180,255,.12);display:flex;flex-wrap:wrap;gap:6px;align-items:center}
  .wn-term-fwd:empty{display:none}
  .wn-term-fwd a{color:#8ec5ff;text-decoration:none;border:1px solid rgba(120,180,255,.3);border-radius:999px;padding:2px 8px;font-family:ui-monospace,Menlo,Consolas,monospace}
  .wn-term-fwd .rm{cursor:pointer;opacity:.7;margin-left:2px}
  .wn-term-keys{display:flex;gap:6px;padding:8px 10px;overflow-x:auto;background:#0f2033;border-top:1px solid rgba(120,180,255,.12)}
  .wn-term-keys .wn-term-btn{flex:0 0 auto;padding:7px 12px}
  .wn-term-input{display:flex;gap:8px;padding:8px 10px 12px;background:#0f2033;padding-bottom:calc(12px + env(safe-area-inset-bottom,0px))}
  .wn-term-input input{flex:1;min-width:0;background:#0a1622;border:1px solid rgba(120,180,255,.25);border-radius:10px;padding:10px 12px;color:#e9f2fb;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px;outline:none}
  .wn-term-input input:focus{border-color:#1e8fff}
  .wn-term-input .wn-term-btn{padding:10px 14px;border-radius:10px}
  `;
  document.head.appendChild(style);
}

function ensureDom() {
  if (els) return els;
  injectStyles();
  const overlay = document.createElement('div');
  overlay.className = 'wn-term-overlay';
  overlay.id = 'wnTermOverlay';
  overlay.innerHTML = `
    <section class="wn-term-sheet" role="dialog" aria-label="终端">
      <header class="wn-term-head">
        <div class="wn-term-title">${icon('terminal')}<span>终端</span></div>
        <div class="wn-term-cwd" id="wnTermCwd">宿主 Shell</div>
        <button class="wn-term-btn" data-act="new">新建</button>
        <button class="wn-term-btn" data-act="forward">转发端口</button>
        <button class="wn-term-btn danger" data-act="close">关闭</button>
      </header>
      <pre class="wn-term-out" id="wnTermOut" tabindex="0"></pre>
      <div class="wn-term-fwd" id="wnTermFwd"></div>
      <div class="wn-term-keys">
        <button class="wn-term-btn" data-key="\u0003">Ctrl+C</button>
        <button class="wn-term-btn" data-key="\t">Tab</button>
        <button class="wn-term-btn" data-key="\u001b[A">↑</button>
        <button class="wn-term-btn" data-key="\u001b[B">↓</button>
        <button class="wn-term-btn" data-act="clear">清屏</button>
        <button class="wn-term-btn" data-act="keepalive" id="wnTermKeep">后台保活</button>
      </div>
      <div class="wn-term-input">
        <input id="wnTermInput" type="text" placeholder="输入命令并回车（例：ls 、cd ..、python3 --version）" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="send">
        <button class="wn-term-btn" data-act="send">发送</button>
      </div>
    </section>`;
  document.body.appendChild(overlay);
  els = {
    overlay,
    out: overlay.querySelector('#wnTermOut'),
    input: overlay.querySelector('#wnTermInput'),
    cwd: overlay.querySelector('#wnTermCwd'),
    fwd: overlay.querySelector('#wnTermFwd'),
    keep: overlay.querySelector('#wnTermKeep'),
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) { closeTerminalSheet(); return; }
    const keyBtn = e.target.closest('[data-key]');
    if (keyBtn) { sendRaw(decodeKey(keyBtn.dataset.key)); return; }
    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === 'close') closeTerminalSheet();
    else if (act === 'new') newSession();
    else if (act === 'forward') forwardPort();
    else if (act === 'clear') { state.buffer = ''; render(); }
    else if (act === 'keepalive') toggleKeepAlive();
    else if (act === 'send') submitLine();
  });
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitLine(); }
  });
  return els;
}

// data-key holds JSON-escaped sequences like "\u0003"; decode once safely
function decodeKey(raw) {
  if (!raw) return '';
  if (raw.startsWith('\\u')) {
    const code = parseInt(raw.slice(2), 16);
    return Number.isFinite(code) ? String.fromCharCode(code) : '';
  }
  return raw;
}

function render() {
  if (!els) return;
  const frag = document.createDocumentFragment();
  // preserve simple sys/err highlighting for lines we injected with prefix markers
  const text = state.buffer;
  els.out.textContent = stripAnsi(text);
  els.out.scrollTop = els.out.scrollHeight;
}

function append(text, cls = '') {
  const clean = stripAnsi(text);
  if (!clean) return;
  const prefix = cls === 'sys' ? '\n[宿主] ' : cls === 'err' ? '\n[错误] ' : '';
  state.buffer += prefix + clean;
  if (state.buffer.length > MAX_BUFFER) state.buffer = state.buffer.slice(state.buffer.length - MAX_BUFFER);
  render();
}

async function newSession() {
  if (!Host.native) { toast('当前环境没有原生宿主', { type: 'error' }); return; }
  try {
    const s = await Host.term.create({ cwd: state.cwd || '', cols: 80, rows: 24 });
    state.sessionId = s.id;
    state.cwd = s.cwd || '';
    state.pty = !!s.pty;
    state.buffer = '';
    append(`终端已连接（${s.id}${state.pty ? ' · PTY' : ' · 行模式，无 PTY'}）\n`, 'sys');
    append(`工作目录：${state.cwd}\n`, 'sys');
    render();
  } catch (e) {
    append('无法创建终端：' + (e.message || e) + '\n', 'err');
  }
}

function ensureSubs() {
  if (state.subs.length) return;
  state.subs.push(Host.on('term.data', (ev) => {
    if (ev.id !== state.sessionId) return;
    append(ev.data || '');
  }));
  state.subs.push(Host.on('term.exit', (ev) => {
    if (ev.id !== state.sessionId) return;
    append(`\n[会话已结束 · 退出码 ${ev.exitCode}]`, 'sys');
    state.sessionId = null;
  }));
  state.subs.push(Host.on('lifecycle', (ev) => {
    if (!state.open) return;
    if (ev.state === 'pause' || ev.state === 'resume') return;
    if (ev.state === 'stop' || ev.state === 'destroy') append(`[生命周期] ${ev.state}`, 'sys');
  }));
}

async function sendRaw(data) {
  if (!state.sessionId) { await newSession(); }
  if (!state.sessionId) return;
  try { await Host.term.write(state.sessionId, data); }
  catch (e) { append('写入失败：' + (e.message || e) + '\n', 'err'); }
}

function submitLine() {
  const v = els.input.value;
  els.input.value = '';
  sendRaw(v + '\n');
}

async function refreshForwards() {
  if (!Host.native) return;
  try { state.forwards = await Host.port.list(); } catch { state.forwards = []; }
  if (!els) return;
  els.fwd.innerHTML = '';
  for (const f of state.forwards) {
    const wrap = document.createElement('span');
    wrap.style.display = 'inline-flex';
    wrap.style.alignItems = 'center';
    wrap.style.gap = '2px';
    const a = document.createElement('a');
    // absolute on the virtual origin (served by the native WebView interceptor → loopback port)
    a.href = `https://webneo.local/__port/${f.localPort}/`;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = `${f.localPort} → ${f.targetHost}:${f.targetPort}`;
    const rm = document.createElement('span');
    rm.className = 'rm';
    rm.textContent = '✕';
    rm.title = '取消转发';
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
    hint: '转发后可在预览/浏览器里打开 https://webneo.local/__port/<本地端口>/ 访问；仅限 127.0.0.1 回环地址。',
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
    if (els) els.keep.classList.toggle('on', next);
    toast(next ? '已开启后台保活（前台服务）' : '已关闭后台保活', { duration: 1800 });
    if (next) refreshForwards();
  } catch (e) {
    toast('无法切换保活：' + (e.message || e), { type: 'error' });
  }
}

export async function openTerminalSheet() {
  if (!Host.native) { toast('终端只在 WebNeo Android 原生外壳内可用', { duration: 2200 }); return; }
  ensureDom();
  ensureSubs();
  state.open = true;
  els.overlay.classList.add('open');
  els.cwd.textContent = state.cwd || '工作区';
  try {
    const st = await Host.lifecycle.state();
    state.keepAlive = !!(st && st.keepAlive);
    els.keep.classList.toggle('on', state.keepAlive);
  } catch { /* ignore */ }
  refreshForwards();
  if (!state.sessionId) await newSession();
  setTimeout(() => els.input.focus(), 60);
}

export function closeTerminalSheet() {
  state.open = false;
  if (els) els.overlay.classList.remove('open');
}

/** Test / automation hook (same style as window.__webneoFit etc.). */
if (typeof window !== 'undefined') {
  window.__webneoTerminal = {
    open: openTerminalSheet,
    close: closeTerminalSheet,
    state,
    exec: async (cmd, opts = {}) => Host.proc.exec(cmd, opts),
    spawn: async (cmd, opts = {}) => Host.proc.spawn(cmd, opts),
    forward: async (port, opts = {}) => Host.port.forward(port, opts),
    fs: Host.fs,
    proc: Host.proc,
    term: Host.term,
    port: Host.port,
    perm: Host.perm,
    lifecycle: Host.lifecycle,
  };
}