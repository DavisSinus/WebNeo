// WebNeo · built-in AI assistant (OpenAI-compatible chat completions with streaming + agent tools)
import { icon } from './icons.js';
import { esc, toast, renderMarkdown, bindCodeCards, copyText, promptDialog } from './ui.js';

const QUICK_PROMPTS = [
  { label: '做一个计算器', icon: 'category', prompt: '帮我做一个美观、适合手机使用的计算器网页，写入当前项目（index.html / styles.css / app.js），支持加减乘除、清除和键盘输入。' },
  { label: '美化当前页面', icon: 'auto_fix_high', prompt: '帮我优化当前项目的视觉设计：改进配色、间距、字体层级和移动端适配，保持原有内容和功能不变。先读取现有文件，再给出修改。' },
  { label: '加个深色模式', icon: 'dark_mode', prompt: '给当前页面添加一个优雅的深色模式切换按钮，并记住用户的选择。先读取现有文件，再修改。' },
  { label: '解释当前文件', icon: 'psychology', prompt: '请解释当前打开文件的代码结构和主要逻辑，用简洁的中文说明。' },
  { label: '修复页面错误', icon: 'bug_report', prompt: '检查当前项目里的代码错误并修复，重点关注 HTML 结构、CSS 布局和 JavaScript 运行时问题。' },
];

const MAX_AGENT_ROUNDS = 8;
const MAX_HISTORY_SENT = 16;

/* ==========================================================================
   Low-level OpenAI-compatible client
   ========================================================================== */

function apiUrl(baseUrl) {
  let b = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!b) b = 'https://api.deepseek.com/v1';
  if (/\/chat\/completions$/i.test(b)) return b;
  return b + '/chat/completions';
}

function parseErrorText(status, text) {
  try {
    const j = JSON.parse(text);
    const msg = j.error?.message || j.message || j.msg || j.error;
    if (msg) return `AI 服务返回错误 (${status})：${typeof msg === 'string' ? msg : JSON.stringify(msg)}`;
  } catch { /* not json */ }
  return `AI 服务返回错误 (${status})：${String(text || '').slice(0, 180) || '无响应内容'}`;
}

function normalizeToolCalls(tcs) {
  if (!Array.isArray(tcs) || !tcs.length) return null;
  return tcs.map((t, i) => ({
    id: t.id || `call_${Date.now()}_${i}`,
    type: 'function',
    function: { name: t.function?.name || '', arguments: typeof t.function?.arguments === 'string' ? t.function.arguments : JSON.stringify(t.function?.arguments || {}) },
  }));
}

/**
 * Stream a chat completion.
 * @returns {Promise<{content: string, toolCalls: Array|null}>}
 */
export async function chatCompletion({ baseUrl, apiKey, model, messages, tools, onDelta, signal, temperature = 0.4, _retried = false }) {
  const body = { model: model || 'deepseek-chat', messages, stream: true, temperature };
  if (tools && tools.length) { body.tools = tools; body.tool_choice = 'auto'; }
  let res;
  try {
    res = await fetch(apiUrl(baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    const err = new Error('无法连接 AI 服务。请检查网络、Base URL 是否正确，以及该服务是否允许浏览器跨域调用（CORS）。');
    err.network = true;
    throw err;
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    // Some OpenAI-compatible providers do not support tool calling: retry once without tools.
    if (res.status === 400 && body.tools && /tool|function/i.test(txt) && !_retried) {
      return chatCompletion({ baseUrl, apiKey, model, messages, onDelta, signal, temperature, _retried: true });
    }
    const err = new Error(parseErrorText(res.status, txt));
    err.status = res.status;
    throw err;
  }

  const ct = res.headers.get('content-type') || '';
  if (!res.body || (ct.includes('application/json') && !ct.includes('event-stream'))) {
    const data = await res.json();
    const msg = data.choices?.[0]?.message || {};
    const content = msg.content || '';
    if (content && onDelta) onDelta(content);
    return { content, toolCalls: normalizeToolCalls(msg.tool_calls) };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  const toolMap = new Map();
  let done = false;

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') { done = true; return; }
    let json;
    try { json = JSON.parse(payload); } catch { return; }
    if (json.error) throw new Error(json.error.message || 'AI 服务返回错误');
    const choice = json.choices?.[0];
    if (!choice) return;
    const delta = choice.delta || choice.message || {};
    if (typeof delta.content === 'string' && delta.content) {
      content += delta.content;
      onDelta?.(delta.content);
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        let slot = toolMap.get(idx);
        if (!slot) { slot = { id: '', type: 'function', function: { name: '', arguments: '' } }; toolMap.set(idx, slot); }
        if (tc.id) slot.id = tc.id;
        if (tc.function) {
          if (tc.function.name) slot.function.name += tc.function.name;
          if (typeof tc.function.arguments === 'string') slot.function.arguments += tc.function.arguments;
        }
      }
    }
  };

  while (!done) {
    const { value, done: streamDone } = await reader.read();
    if (streamDone) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      handleLine(line);
      if (done) break;
    }
  }
  if (buffer.trim()) handleLine(buffer);

  const toolCalls = toolMap.size ? normalizeToolCalls([...toolMap.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1])) : null;
  return { content, toolCalls };
}

/* ==========================================================================
   AIAssistant
   ========================================================================== */

export class AIAssistant {
  /**
   * @param {object} els { sheet, backdrop, messages, quick, input, sendBtn, closeBtn, settingsBtn, agentToggle, modelLabel, avatar }
   * @param {object} app bridge
   */
  constructor(els, app) {
    this.els = els;
    this.app = app;
    this.open = false;
    this.busy = false;
    this.abortCtrl = null;
    this.history = [];        // [{ role, content, steps?, error? }]
    this._live = null;        // { content, steps, error, aborted }
    this._renderScheduled = false;
    this._bound = false;
  }

  init() {
    if (this._bound) return;
    this._bound = true;
    this.els.avatar.innerHTML = icon('wand_stars');
    this.els.closeBtn.innerHTML = icon('close');
    this.els.settingsBtn.innerHTML = icon('settings');
    this.els.sendBtn.innerHTML = icon('send');
    this.els.closeBtn.addEventListener('click', () => this.hide());
    this.els.backdrop.addEventListener('click', () => this.hide());
    this.els.settingsBtn.addEventListener('click', () => this.app.openAiSettings?.());
    this.els.agentToggle.addEventListener('click', () => {
      const s = this.app.getSettings();
      s.ai.agent = !s.ai.agent;
      this.app.saveSettings();
      this.updateHeader();
      toast(s.ai.agent ? 'Agent 模式已开启：AI 可读写项目文件' : 'Agent 模式已关闭：AI 只输出代码建议');
    });
    this.els.sendBtn.addEventListener('click', () => this._onSendOrStop());
    this.els.input.addEventListener('input', () => this._autoGrow());
    this.els.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        this._onSendOrStop();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.open) this.hide();
    });
    this.updateHeader();
  }

  _autoGrow() {
    const ta = this.els.input;
    ta.style.height = 'auto';
    ta.style.height = Math.min(132, ta.scrollHeight) + 'px';
  }

  updateHeader() {
    const s = this.app.getSettings().ai;
    const configured = !!s.apiKey;
    this.els.modelLabel.textContent = configured ? `${s.model || '模型'} · ${s.agent ? 'Agent 模式' : '对话模式'}` : '未配置 API Key';
    this.els.modelLabel.title = configured ? `${s.baseUrl} · ${s.model}` : '点击右侧设置按钮配置 AI 服务';
    this.els.agentToggle.classList.toggle('on', !!s.agent);
    this.els.agentToggle.title = s.agent ? 'Agent 模式已开启：AI 可自动读取与修改项目文件' : 'Agent 模式已关闭：AI 只输出代码建议';
  }

  /* ---------------- open / close ---------------- */

  show() {
    if (this.open) return;
    this.open = true;
    this.els.sheet.classList.add('open');
    this.els.sheet.setAttribute('aria-hidden', 'false');
    this.els.backdrop.classList.add('open');
    document.getElementById('app')?.classList.add('ai-open');
    this.updateHeader();
    this.renderAll();
    this._scrollToBottom(true);
  }

  hide() {
    if (!this.open) return;
    this.open = false;
    this.els.sheet.classList.remove('open');
    this.els.sheet.setAttribute('aria-hidden', 'true');
    this.els.backdrop.classList.remove('open');
    document.getElementById('app')?.classList.remove('ai-open');
  }

  toggle() { this.open ? this.hide() : this.show(); }

  /** Called when switching projects */
  setHistory(history) {
    this.history = Array.isArray(history) ? history.slice(-30) : [];
    if (this.open) this.renderAll();
  }

  _persist() {
    try { this.app.saveAiHistory?.(this.history.slice(-30)); } catch { /* */ }
  }

  /* ---------------- rendering ---------------- */

  _quickList() {
    const extra = (this.app.getPluginQuickActions?.() || []).map((q) => ({ label: q.label, icon: q.icon || 'extension', prompt: q.prompt }));
    // 首页（未打开项目）时，先给一个「盘点全部项目」的入口
    const head = this.app.getProject?.()
      ? []
      : [{ label: '盘点我的项目', icon: 'folder_special', prompt: '先用 list_projects 列出 WebNeo 里的所有项目，用一句话概括每个项目大概是做什么的（需要时读一下入口文件），最后问我想改哪个项目。' }];
    return [...head, ...QUICK_PROMPTS, ...extra];
  }

  renderQuick() {
    this.els.quick.innerHTML = this._quickList().map((q, i) => `<button class="q-chip" data-quick="${i}">${icon(q.icon)}<span>${esc(q.label)}</span></button>`).join('');
    this.els.quick.querySelectorAll('[data-quick]').forEach((b) => b.addEventListener('click', () => {
      const q = this._quickList()[Number(b.dataset.quick)];
      if (q) this.submit(q.prompt);
    }));
  }

  renderAll() {
    this.renderQuick();
    this.updateHeader();
    const box = this.els.messages;
    box.innerHTML = '';
    if (!this.history.length && !this._live) {
      box.appendChild(this._buildWelcome());
      return;
    }
    for (const msg of this.history) box.appendChild(this._buildMessageEl(msg));
    if (this._live) box.appendChild(this._buildLiveEl());
    this._bindAllCodeCards(box);
    this._scrollToBottom(true);
  }

  _buildWelcome() {
    const wrap = document.createElement('div');
    wrap.className = 'ai-welcome';
    const configured = !!this.app.getSettings().ai.apiKey;
    wrap.innerHTML = `
      <div class="ai-welcome-ic">${icon('wand_stars')}</div>
      <h3>需要我帮你做点什么？</h3>
      <p>我可以生成完整网页、解释代码、修复错误，开启 Agent 模式后还能直接读写当前项目的文件。</p>
      ${configured ? '' : `<div class="ai-setup-card">
        <p>还没有配置 AI 服务。支持 DeepSeek、OpenAI、通义千问等任何 OpenAI 兼容接口，API Key 只保存在本机浏览器。</p>
        <button class="btn btn-tonal" id="aiSetupBtn">${icon('key')}配置 AI 服务</button>
      </div>`}`;
    wrap.querySelector('#aiSetupBtn')?.addEventListener('click', () => this.app.openAiSettings?.());
    return wrap;
  }

  _stepsHtml(steps) {
    if (!steps || !steps.length) return '';
    return `<div class="steps">${steps.map((s) => `
      <div class="tool-step ${s.state || 'done'}">
        <span class="step-ic">${icon(s.icon || (s.state === 'error' ? 'error' : s.state === 'running' ? 'sync' : 'check'))}</span>
        <span class="step-text">${s.html || esc(s.title || '')}</span>
        <span class="step-state">${s.state === 'running' ? '' : s.state === 'error' ? '失败' : '完成'}</span>
      </div>`).join('')}</div>`;
  }

  _bubbleInner(msg, { streaming = false } = {}) {
    const stepsHtml = this._stepsHtml(msg.steps);
    if (msg.error && !msg.content) return stepsHtml + `<div class="md">${esc(msg.error)}</div>`;
    const rendered = renderMarkdown(msg.content || '', { codeActions: true });
    msg._codeBlocks = rendered.codeBlocks;
    let md = rendered.html;
    if (!msg.content && streaming) md = `<span class="typing"><i></i><i></i><i></i></span>`;
    if (streaming && msg.content) md += `<span class="typing" style="margin-left:6px"><i></i><i></i><i></i></span>`;
    return stepsHtml + `<div class="md">${md}</div>` + (msg.error ? `<div class="msg-note" style="color:var(--md-sys-color-error)">${esc(msg.error)}</div>` : '');
  }

  _buildMessageEl(msg) {
    const el = document.createElement('div');
    el.className = `msg ${msg.role}`;
    if (msg.role === 'user') {
      el.innerHTML = `<div class="bubble">${esc(msg.content)}</div>`;
    } else {
      if (msg.error && !msg.content) el.classList.add('msg-error');
      el.innerHTML = `<div class="bubble">${this._bubbleInner(msg)}</div>`;
      el._msg = msg;
      this._bindCardActions(el, msg);
    }
    return el;
  }

  _buildLiveEl() {
    const el = document.createElement('div');
    el.className = 'msg assistant';
    el.innerHTML = `<div class="bubble" id="liveBubble">${this._bubbleInner(this._live, { streaming: true })}</div>`;
    this._liveEl = el;
    this._liveBubble = el.querySelector('#liveBubble');
    this._bindCardActions(el, this._live);
    return el;
  }

  _scheduleLiveUpdate() {
    if (this._renderScheduled) return;
    this._renderScheduled = true;
    requestAnimationFrame(() => {
      this._renderScheduled = false;
      if (!this._live || !this._liveBubble) return;
      const nearBottom = this._isNearBottom();
      this._liveBubble.innerHTML = this._bubbleInner(this._live, { streaming: true });
      this._bindCardActions(this._liveEl, this._live);
      if (nearBottom) this._scrollToBottom();
    });
  }

  _isNearBottom() {
    const box = this.els.messages;
    return box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  }

  _scrollToBottom(force = false) {
    const box = this.els.messages;
    if (force || this._isNearBottom()) box.scrollTop = box.scrollHeight;
  }

  _bindCardActions(rootEl, msg) {
    if (!msg || !msg._codeBlocks || !msg._codeBlocks.length) return;
    bindCodeCards(rootEl, msg._codeBlocks, (block, btn) => this._applyBlock(block, btn));
  }

  _bindAllCodeCards(root) {
    root.querySelectorAll('.msg.assistant').forEach((el) => {
      if (el._msg) this._bindCardActions(el, el._msg);
    });
  }

  async _applyBlock(block, btn) {
    const project = this.app.getProject();
    if (!project) { toast('请先在首页打开一个项目，再应用这段代码', { type: 'error' }); return; }
    const files = project.files || {};
    const lang = (block.lang || '').toLowerCase();
    let target = '';
    if (block.path && /^[\w./-]+$/.test(block.path)) target = block.path.replace(/^\.?\//, '');
    if (!target) {
      const findExt = (exts) => Object.keys(files).find((f) => exts.some((e) => f.toLowerCase().endsWith(e)));
      if (lang === 'html' || lang === 'htm') target = project.entry || 'index.html';
      else if (lang === 'css') target = findExt(['.css']) || 'styles.css';
      else if (lang === 'js' || lang === 'javascript') target = findExt(['.js', '.mjs']) || 'app.js';
      else if (lang === 'json') target = findExt(['.json']) || 'data.json';
      else target = '';
    }
    if (!target) { toast('无法判断这段代码对应的文件名', { type: 'error' }); return; }
    const existed = files[target] !== undefined;
    if (existed) this.app.updateFile(target, block.code, { source: 'ai' });
    else this.app.createFile(target, block.code, { source: 'ai', silent: true });
    btn.innerHTML = `${icon('check')}<span>已应用</span>`;
    btn.classList.remove('code-apply');
    btn.style.color = '#6ee7b7';
    toast(`${existed ? '已应用到' : '已创建'} ${target}`, { type: 'success', action: { label: '查看', onClick: () => { this.hide(); this.app.openFile?.(target); this.app.navigate?.('code'); } } });
  }

  /* ---------------- send flow ---------------- */

  _onSendOrStop() {
    if (this.busy) { this.stop(); return; }
    const text = this.els.input.value.trim();
    if (!text) { this.els.input.focus(); return; }
    this.submit(text);
  }

  stop() {
    if (this.abortCtrl) { try { this.abortCtrl.abort(); } catch { /* */ } }
  }

  async submit(text) {
    if (this.busy) { toast('AI 正在回复中，请稍候'); return; }
    const s = this.app.getSettings().ai;
    if (!s.apiKey) {
      // Show the welcome setup card if not present
      if (!this.els.messages.querySelector('.ai-setup-card')) this.renderAll();
      this._scrollToBottom(true);
      toast('请先配置 AI 服务的 API Key', { icon: 'key' });
      this.app.openAiSettings?.();
      return;
    }
    // 首页也能用：没有打开项目时，AI 通过 list_projects 访问 WebNeo 里所有项目
    this.els.input.value = '';
    this._autoGrow();
    // replace welcome
    if (this.els.messages.querySelector('.ai-welcome')) this.els.messages.innerHTML = '';

    const userMsg = { role: 'user', content: text };
    this.history.push(userMsg);
    this.els.messages.appendChild(this._buildMessageEl(userMsg));

    this.busy = true;
    this.els.sendBtn.innerHTML = icon('close');
    this.els.sendBtn.title = '停止生成';
    this.els.input.disabled = true;

    this._live = { content: '', steps: [], error: '' };
    this._liveEl = null;
    this.els.messages.appendChild(this._buildLiveEl());
    this._scrollToBottom(true);

    this.abortCtrl = new AbortController();
    let finished = false;
    try {
      const finalText = await this._runAgentLoop(s, text, this.abortCtrl.signal);
      finished = true;
      const assistantMsg = {
        role: 'assistant',
        content: (finalText || '').trim() || (this._live.steps.length ? this._summarizeSteps() : '（没有返回内容）'),
        steps: this._live.steps.length ? this._live.steps.map(({ state, icon: _i, html: _h, ...rest }) => ({ ...rest, state: 'done' })) : undefined,
      };
      // if final text is empty but steps exist, remove overly verbose summary from content when steps carry info
      if (assistantMsg.steps && !(finalText || '').trim()) assistantMsg.content = this._summarizeSteps();
      this.history.push(assistantMsg);
      this._live = null;
      this._persist();
      this.renderAll();
    } catch (e) {
      const aborted = e && e.name === 'AbortError';
      if (aborted) {
        const partial = (this._live.content || '').trim();
        if (partial) {
          this.history.push({ role: 'assistant', content: partial + '\n\n_（已停止生成）_', steps: this._live.steps.length ? this._live.steps : undefined });
        }
        this._live = null;
        this._persist();
        this.renderAll();
        toast('已停止生成');
      } else {
        const errText = (e && e.message) || '未知错误';
        if (this._liveEl) {
          this._liveEl.classList.add('msg-error');
          this._live.error = errText;
          this._liveBubble.innerHTML = this._bubbleInner(this._live, { streaming: false });
        }
        this._live = null;
      }
    } finally {
      this.busy = false;
      this.abortCtrl = null;
      this.els.sendBtn.innerHTML = icon('send');
      this.els.sendBtn.title = '发送';
      this.els.input.disabled = false;
      this.els.input.focus({ preventScroll: true });
    }
  }

  _summarizeSteps() {
    const parts = [];
    for (const s of this._live.steps) {
      if (s.state === 'error') parts.push(`· ${s.title}：失败`);
      else if (s.title) parts.push(`· ${s.title}`);
    }
    return `已完成操作：\n${parts.join('\n')}`;
  }

  /* ---------------- agent loop ---------------- */

  _systemPrompt(agent, project, extraTools) {
    const projects = this.app.getProjects?.() || [];
    const current = project || null;
    const files = Object.keys(current?.files || {});
    const list = files.map((f) => `${f}（${(current.files[f] || '').length} 字符）`).join('、');
    const active = current ? this.app.getActiveFile?.() : '';
    const roster = projects.slice(0, 60).map((p) => `- ${p.name}｜${p.appType === 'webapp' ? 'WebApp' : 'Web'}｜${Object.keys(p.files || {}).length} 个文件｜入口 ${p.entry || '—'}｜id ${p.id}`).join('\n');
    const lines = [
      '你是「Neo AI」，内嵌在 WebNeo（移动端优先的网页开发 WebApp IDE）中的 AI 编程助手。',
      current
        ? `当前项目：「${current.name}」，入口文件：${current.entry}。`
        : '用户当前没有打开任何项目（在 WebNeo 首页）。你可以访问 WebNeo 里的全部项目，需要动文件时先用 list_projects 看清项目列表。',
      current ? `当前项目文件：${list || '（空）'}。` : '',
      roster ? `WebNeo 全部项目（${projects.length} 个，文件工具可用 project 参数按名称或 id 指定）：\n${roster}` : 'WebNeo 里还没有项目。',
      active ? `用户当前打开的文件：${active}。` : '',
      '技术约定：使用原生 HTML / CSS / JavaScript，不引入构建工具；代码语义清晰、移动端响应式；界面文案用简体中文；输出 Markdown，代码用带语言和文件名的代码块。',
      agent
        ? '你可以调用工具读取文件，范围是 WebNeo 的全部项目：file 工具的 project 参数填项目名或 id，省略则指当前打开的项目。写入和删除只允许作用于【当前打开的项目】，并且每写一次 / 删一次都会弹给用户确认——用户拒绝时不要重试，改为说明你的建议。修改文件前先用 read_file 了解现有内容；write_file 必须给出完整文件内容；尽量少改动无关代码。如果需要改的是别的项目，请告诉用户先切换到该项目。全部操作完成后，用简洁的中文向用户总结改了什么、如何使用（只总结真正被允许执行的操作）。不要编造没有执行过的操作。'
        : '当前为对话模式，不能直接修改文件：请在回答中给出完整可用的代码块，并标注文件名（例如 ```html index.html），方便用户一键应用。',
      extraTools.length ? `你还可以调用这些插件提供的工具：${extraTools.map((t) => t.displayName).join('、')}。` : '',
    ];
    return lines.filter(Boolean).join('\n');
  }

  _toolDefs(pluginTools) {
    const projectParam = { type: 'string', description: '项目名称或 id；省略时操作当前打开的项目（WebNeo 里的任意项目都能操作）' };
    const defs = [
      {
        type: 'function',
        function: {
          name: 'list_projects',
          description: '列出 WebNeo 里的所有项目（名称、类型、文件数、入口、id），跨项目操作前先调用它',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      },
      {
        type: 'function',
        function: {
          name: 'list_files',
          description: '列出某个项目的所有文件及其行数',
          parameters: { type: 'object', properties: { project: projectParam }, additionalProperties: false },
        },
      },
      {
        type: 'function',
        function: {
          name: 'read_file',
          description: '读取某个项目里某个文件的完整内容',
          parameters: { type: 'object', properties: { path: { type: 'string', description: '文件路径，例如 index.html 或 styles.css' }, project: projectParam }, required: ['path'] },
        },
      },
      {
        type: 'function',
        function: {
          name: 'write_file',
          description: '创建或覆盖写入一个文本文件（仅限当前打开的项目；写入前会请用户确认），content 必须是修改后的完整文件内容',
          parameters: { type: 'object', properties: { path: { type: 'string', description: '文件路径，例如 index.html' }, content: { type: 'string', description: '完整的文件内容' } }, required: ['path', 'content'] },
        },
      },
      {
        type: 'function',
        function: {
          name: 'delete_file',
          description: '删除当前项目里的一个文件（仅限当前打开的项目；删除前会请用户确认；不能删除入口 HTML 文件）',
          parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        },
      },
    ];
    for (const t of pluginTools) {
      defs.push({ type: 'function', function: { name: t.name, description: t.description || t.displayName, parameters: t.parameters || { type: 'object', properties: {} } } });
    }
    return defs;
  }

  _validPath(path) {
    const p = String(path || '').trim().replace(/^\.?\//, '').replace(/\\/g, '/');
    if (!p || p.includes('..') || p.startsWith('/') || p.length > 120) return '';
    if (!/^[\w\u4e00-\u9fa5][\w\u4e00-\u9fa5./ -]*$/.test(p)) return '';
    if (/[./ ]$/.test(p)) return '';
    return p;
  }

  /** 解析 project 参数：省略 → 当前项目；否则按 id / 名称（含唯一模糊匹配）定位。 */
  _pickProject(ref) {
    const all = this.app.getProjects?.() || [];
    const cur = this.app.getProject?.() || null;
    const key = String(ref || '').trim();
    if (!key) {
      return cur ? { project: cur } : { error: '当前没有打开项目；请先 list_projects 看项目列表，再用 project 参数指定要操作的项目' };
    }
    const byId = all.find((p) => p.id === key);
    if (byId) return { project: byId };
    const lower = key.toLowerCase();
    const exact = all.find((p) => String(p.name || '').toLowerCase() === lower);
    if (exact) return { project: exact };
    const fuzzy = all.filter((p) => String(p.name || '').toLowerCase().includes(lower));
    if (fuzzy.length === 1) return { project: fuzzy[0] };
    if (fuzzy.length > 1) return { error: `项目名「${key}」匹配到多个项目：${fuzzy.map((p) => p.name).join('、')}，请用 id 指定` };
    return { error: `找不到项目「${key}」。现有项目：${all.map((p) => p.name).join('、') || '（空）'}` };
  }

  /** 写入 / 删除前的用户确认（由 app.js 提供具体对话框；没有提供回调时默认拒绝）。 */
  async _confirmMutation(info) {
    const fn = this.app.confirmAiAction;
    if (typeof fn !== 'function') return false;
    try { return !!(await fn(info)); } catch { return false; }
  }

  async _runTool(name, rawArgs, pluginTools) {
    let args = {};
    try { args = rawArgs ? JSON.parse(rawArgs) : {}; } catch { return { ok: false, text: `参数不是合法的 JSON：${String(rawArgs).slice(0, 120)}` }; }
    const pluginTool = pluginTools.find((t) => t.name === name);
    try {
      if (pluginTool) {
        const out = pluginTool.execute(args);
        return { ok: true, text: typeof out === 'string' ? out : JSON.stringify(out ?? null) };
      }

      if (name === 'list_projects') {
        const all = this.app.getProjects?.() || [];
        const cur = this.app.getProject?.() || null;
        const list = all.map((p) => ({
          id: p.id,
          name: p.name,
          type: p.appType === 'webapp' ? 'WebApp' : 'Web',
          files: Object.keys(p.files || {}).length,
          entry: p.entry || '',
          current: cur ? cur.id === p.id : false,
        }));
        return { ok: true, text: JSON.stringify(list), title: '查看所有项目', detail: `${list.length} 个项目`, icon: 'folder_special' };
      }

      const picked = this._pickProject(args.project);
      if (picked.error) return { ok: false, text: picked.error, title: '定位项目失败', detail: String(args.project || ''), icon: 'error' };
      const project = picked.project;
      const files = project.files || {};
      const isCurrent = (this.app.getProject?.() || null)?.id === project.id;
      const label = isCurrent ? '' : `${project.name} / `;
      const persist = async () => {
        project.updatedAt = Date.now();
        if (!isCurrent) await this.app.saveProjectById?.(project.id);
      };

      switch (name) {
        case 'list_files': {
          const list = Object.keys(files).map((p) => ({ path: p, lines: (files[p] || '').split('\n').length, chars: (files[p] || '').length }));
          return { ok: true, text: JSON.stringify({ project: project.name, files: list }), title: '列出项目文件', detail: `${project.name} · ${list.length} 个文件`, icon: 'folder_open' };
        }
        case 'read_file': {
          const p = this._validPath(args.path);
          if (!p || files[p] === undefined) return { ok: false, text: `文件不存在：${args.path}。项目「${project.name}」现有文件：${Object.keys(files).join(', ') || '（空）'}`, title: '读取文件失败', detail: label + String(args.path || ''), icon: 'description' };
          return { ok: true, text: files[p], title: '读取文件', detail: label + p, icon: 'description' };
        }
        case 'write_file': {
          const p = this._validPath(args.path);
          if (!p) return { ok: false, text: `文件路径不合法：${args.path}`, title: '写入文件失败', detail: label + String(args.path || ''), icon: 'save' };
          if (typeof args.content !== 'string') return { ok: false, text: 'content 必须是字符串（完整文件内容）', title: '写入文件失败', detail: label + p, icon: 'save' };
          if (!isCurrent) return { ok: false, text: `出于安全考虑，AI 只能修改当前打开的项目；「${project.name}」不是当前项目。请在回答里告诉用户先切换到该项目再操作。`, title: '已阻止跨项目写入', detail: project.name, icon: 'lock' };
          const existed = files[p] !== undefined;
          const approved = await this._confirmMutation({ action: existed ? 'overwrite' : 'create', project, path: p, oldContent: existed ? files[p] : '', newContent: args.content });
          if (!approved) return { ok: false, text: '用户拒绝了这次写入，文件没有改动。不要重试；请说明你的修改建议或询问用户想怎么调整。', title: existed ? '已拒绝写入' : '已拒绝创建', detail: p, icon: 'lock' };
          if (existed) this.app.updateFile(p, args.content, { source: 'ai', silent: true });
          else this.app.createFile(p, args.content, { source: 'ai', silent: true });
          const lineCount = args.content.split('\n').length;
          return { ok: true, text: `已在项目「${project.name}」${existed ? '更新' : '创建'} ${p}（${lineCount} 行，${args.content.length} 字符）`, title: existed ? '修改文件' : '创建文件', detail: label + p, icon: 'save' };
        }
        case 'delete_file': {
          const p = this._validPath(args.path);
          if (!p || files[p] === undefined) return { ok: false, text: `文件不存在：${args.path}`, title: '删除文件失败', detail: label + String(args.path || ''), icon: 'delete' };
          if (!isCurrent) return { ok: false, text: `出于安全考虑，AI 只能删除当前打开的项目里的文件；「${project.name}」不是当前项目。`, title: '已阻止跨项目删除', detail: project.name, icon: 'lock' };
          if (p === project.entry || /\.html?$/i.test(p) && Object.keys(files).filter((f) => /\.html?$/i.test(f)).length <= 1) return { ok: false, text: '不能删除项目唯一的 HTML 入口文件', title: '删除文件失败', detail: label + p, icon: 'delete' };
          const approved = await this._confirmMutation({ action: 'delete', project, path: p, oldContent: files[p], newContent: '' });
          if (!approved) return { ok: false, text: '用户拒绝了这次删除，文件还在。不要重试；请说明你的理由或询问用户。', title: '已拒绝删除', detail: p, icon: 'lock' };
          this.app.deleteFile(p, { source: 'ai', silent: true });
          return { ok: true, text: `已在项目「${project.name}」删除 ${p}`, title: '删除文件', detail: label + p, icon: 'delete' };
        }
        default:
          return { ok: false, text: `未知工具：${name}` };
      }
    } catch (e) {
      return { ok: false, text: `工具执行出错：${e.message || e}`, title: name, icon: 'error' };
    }
  }

  async _runAgentLoop(settings, userText, signal) {
    const project = this.app.getProject();
    const agent = !!settings.agent;
    const pluginTools = agent ? (this.app.getPluginAiTools?.() || []) : [];
    const toolDefs = agent ? this._toolDefs(pluginTools) : null;

    // API message history: previous turns (plain text) + current user text
    const prior = this.history.slice(0, -1).slice(-MAX_HISTORY_SENT)
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content && !m._transient)
      .map((m) => ({ role: m.role, content: m.role === 'assistant' && m.steps?.length ? m.content : m.content }));
    const messages = [
      { role: 'system', content: this._systemPrompt(agent, project, pluginTools) },
      ...prior,
      { role: 'user', content: userText },
    ];

    const live = this._live;
    const textParts = [];
    for (let round = 0; round < MAX_AGENT_ROUNDS; round++) {
      const roundStart = live.content.length;
      const res = await chatCompletion({
        baseUrl: settings.baseUrl,
        apiKey: settings.apiKey,
        model: settings.model,
        messages,
        tools: toolDefs,
        signal,
        onDelta: (delta) => {
          live.content += delta;
          this._scheduleLiveUpdate();
        },
      });

      if (!res.toolCalls || !res.toolCalls.length) {
        return live.content;
      }

      // Round produced tool calls: keep any narration before them, then run the tools.
      const roundText = live.content.slice(roundStart).trim();
      if (roundText) textParts.push(roundText);
      live.content = textParts.join('\n\n');
      this._scheduleLiveUpdate();
      messages.push({ role: 'assistant', content: res.content || '', tool_calls: res.toolCalls });

      for (const call of res.toolCalls) {
        const name = call.function.name;
        let args = {};
        try { args = JSON.parse(call.function.arguments || '{}'); } catch { args = {}; }
        const prettyName = this._toolTitle(name, args, pluginTools);
        const step = { state: 'running', title: prettyName.title, html: prettyName.html, icon: prettyName.icon };
        live.steps.push(step);
        this._scheduleLiveUpdate();
        // let the UI paint the running state
        await new Promise((r) => setTimeout(r, 30));
        const result = await this._runTool(name, call.function.arguments, pluginTools);
        step.state = result.ok ? 'done' : 'error';
        if (result.title && result.ok) step.title = `${result.title} ${result.detail || ''}`.trim();
        else if (result.title) step.title = `${result.title} ${result.detail || ''}`.trim();
        step.html = result.ok && result.title ? `${esc(result.title)} <code>${esc(result.detail || '')}</code>` : esc(step.title);
        step.icon = result.icon || step.icon;
        this._scheduleLiveUpdate();
        messages.push({ role: 'tool', tool_call_id: call.id, content: typeof result.text === 'string' ? result.text : JSON.stringify(result.text) });
      }
    }
    // max rounds reached
    return live.content || '已达到单次任务的最大工具调用轮数。';
  }

  _toolTitle(name, args, pluginTools) {
    const p = args.path || '';
    const map = {
      list_projects: { title: '查看所有项目', html: `查看所有项目`, icon: 'folder_special' },
      list_files: { title: '查看项目文件', html: `查看项目文件列表`, icon: 'folder_open' },
      read_file: { title: `读取文件 ${p}`, html: `读取文件 <code>${esc(p)}</code>`, icon: 'description' },
      write_file: { title: `修改文件 ${p}`, html: `写入文件 <code>${esc(p)}</code>`, icon: 'save' },
      delete_file: { title: `删除文件 ${p}`, html: `删除文件 <code>${esc(p)}</code>`, icon: 'delete' },
    };
    if (map[name]) return map[name];
    const pt = pluginTools.find((t) => t.name === name);
    return { title: pt ? `插件工具 ${pt.displayName}` : name, html: pt ? `调用插件工具 <code>${esc(pt.displayName)}</code>` : esc(name), icon: 'extension' };
  }

  /* ---------------- direct ask (for plugins) ---------------- */

  async ask(prompt, opts = {}) {
    const s = this.app.getSettings().ai;
    if (!s.apiKey) throw new Error('尚未配置 AI 服务，请先在设置中填写 API Key');
    const res = await chatCompletion({
      baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.model,
      messages: [{ role: 'system', content: opts.system || '你是 WebNeo 内置的 AI 助手，请用简洁的中文回答。' }, { role: 'user', content: prompt }],
    });
    return res.content;
  }
}