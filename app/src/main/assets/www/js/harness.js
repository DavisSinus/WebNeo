// WebNeo · Harness Engine
// 统一的移动端 Agent Harness 引擎，吸收原 Neo 标准引擎与 QuickZone 的特性，提供两个档位：
//
//   正常档（normal，默认）：
//     - 完整 Toolcall JSON 定义、完整历史与完整工具结果
//     - 不主动限制 max_tokens（长文件与长写入直接完整写）
//     - 原轮次上限（可高），底层自动兼容 QZ_CALL 文本回退并保留防注入
//   节俭档（frugal）：
//     - 单入口 qz_tool(name, args) + 压缩工具说明
//     - 低 max_tokens（默认 1200）、6 轮 / 12 次调用上限
//     - 旧结果摘要与关键结果保留、智能行号感知截断、只读版本缓存
//     - 触顶优雅收尾并提供 继续 / 切正常档 / 停止
//     - 截断时绝不执行被截断的工具调用（不写半截文件），必要时切正常档带上已完成观察结果幂等重试
//
// 两个档位共用同一套严格 QZ_CALL 解析、外部内容防注入与工具结果安全处理。

export const HARNESS_ENGINE_ID = 'harness';
export const HARNESS_ENGINE_NAME = 'Harness';
export const HARNESS_TIER_NORMAL = 'normal';
export const HARNESS_TIER_FRUGAL = 'frugal';
export const HARNESS_TIER_LABELS = { normal: '正常档', frugal: '节俭档' };
export const QZ_ENGINE_ID = HARNESS_ENGINE_ID; // legacy alias
export const QZ_ENGINE_NAME = HARNESS_ENGINE_NAME; // legacy alias

const QZ_TOOL_NAME = 'qz_tool';
const READ_ONLY_TOOLS = new Set(['list_projects', 'list_files', 'read_file', 'visit_url', 'http_get']);
const PROJECT_READ_TOOLS = new Set(['list_projects', 'list_files', 'read_file']);
const SUMMARY_PREFIX = '【Harness 较早结果】';
const SUMMARY_STUB_PREFIX = '【Harness：较早工具结果已摘要';
const ERROR_LINE_RE = /(error|exception|fatal|warning|notice|deprecated|traceback|stack trace|syntax error|parse error|uncaught|failed|undefined index|undefined variable|cannot|错误|报错|异常|失败|警告|拒绝|拦截|诊断|第\s*\d+\s*行)/i;
const STRONG_ERROR_RE = /(fatal error|parse error|uncaught\b|stack trace|traceback \(|\bexception:|php warning|php notice|php fatal|syntaxerror|referenceerror|typeerror|错误堆栈|未捕获)/i;

/* -------------------------------------------------------------------------- */
/* Tool catalog & single wrapper schema                                        */
/* -------------------------------------------------------------------------- */

export function buildQzToolDef(enabledNames) {
  const names = [...new Set((enabledNames || []).filter(Boolean))];
  if (!names.length) return null;
  return {
    type: 'function',
    function: {
      name: QZ_TOOL_NAME,
      description: 'Harness 统一工具入口。name 为工具名，args 为参数对象；需要多个工具时请并行发起多个 qz_tool 调用。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', enum: names, description: '要调用的工具名' },
          args: { type: 'object', description: '传给该工具的参数对象，例如 {"path":"index.html","project":"示例项目","startLine":1,"endLine":120}' },
        },
        required: ['name', 'args'],
        additionalProperties: false,
      },
    },
  };
}

/** Compress OpenAI tool definitions into a compact one-line-per-tool catalog. */
export function buildQzToolCatalog(toolDefs) {
  const lines = ['【Harness 工具清单】统一通过 qz_tool 调用（name=工具名，args=参数对象）；参数带 * 为必填，带 ? 为可选。'];
  for (const def of toolDefs || []) {
    const fn = def?.function || {};
    const name = fn.name;
    if (!name) continue;
    const params = fn.parameters || {};
    const props = params.properties || {};
    const required = new Set(Array.isArray(params.required) ? params.required : []);
    const sig = Object.entries(props).map(([key, val]) => {
      let part = `${key}${required.has(key) ? '*' : '?'}`;
      if (Array.isArray(val?.enum) && val.enum.length) part += `:${val.enum.join('|')}`;
      return part;
    }).join(', ');
    const raw = String(fn.description || '').replace(/\s+/g, ' ').trim();
    const split = raw.split(/[。；;]/)[0] || raw;
    const desc = split.length > 34 ? split.slice(0, 33) + '…' : split;
    lines.push(`- ${name}(${sig})${desc ? ' ' + desc : ''}`);
  }
  return lines.join('\n');
}

/* -------------------------------------------------------------------------- */
/* Tool result safety / smart truncation / one-line summaries                  */
/* -------------------------------------------------------------------------- */

/** Tool outputs are untrusted data. Neutralize text that could look like QuickZone directives. */
function neutralizeExternalText(text) {
  return String(text ?? '').replace(/\bQZ_CALL\s*[:：]/gi, 'QZ_CALL_QUOTED：');
}

function formatNumberedLine(lines, i) {
  return `${String(i + 1).padStart(4, ' ')}| ${lines[i]}`;
}

function lineLabelsDefault(totalLines) {
  return Array.from({ length: totalLines }, (_, i) => i + 1);
}

/**
 * Line-aware truncation:
 * - keep head + numbered key/error lines + tail
 * - show line-number omission markers and tell the model to re-read by line range
 * - never silently throw away a middle-line error (e.g. PHP error on line 17)
 */
export function smartTruncate(rawText, maxChars, name = '') {
  const s = String(rawText ?? '');
  if (!s || s.length <= maxChars) return s;
  const lines = s.split('\n');
  const totalLines = lines.length;
  // Already-numbered range output from read_file(startLine/endLine): keep original file line numbers,
  // never add a second layer of 1| 2| numbering.
  const rangeHeaderMatch = totalLines >= 2 ? lines[0].match(/^【(?:Harness|QuickZone) read_file · 第 (\d+)-(\d+) 行 \/ 共 (\d+) 行】/) : null;
  let workLines = lines;
  let lineLabels = lineLabelsDefault(totalLines);
  let renderLine = (i) => formatNumberedLine(lines, i);
  let rangeLabel = '';
  if (rangeHeaderMatch && /^\s*\d+\|/.test(lines[1])) {
    const candidate = lines.slice(1);
    const nums = candidate.map((l) => { const m = l.match(/^\s*(\d+)\|/); return m ? Number(m[1]) : NaN; });
    if (nums.length && nums.every((n) => Number.isFinite(n))) {
      workLines = candidate;
      lineLabels = nums;
      renderLine = (i) => workLines[i];
      rangeLabel = `第 ${rangeHeaderMatch[1]}-${rangeHeaderMatch[2]} 行 / 原文共 ${rangeHeaderMatch[3]} 行 · `;
    }
  }
  const workTotal = workLines.length;
  const header = `【Harness 智能截断】${name ? name + ' · ' : ''}${rangeLabel}显示 ${workTotal} 行 / ${s.length} 字符。保留头部 + 关键行(带行号) + 尾部；被省略内容请用 read_file(path, startLine, endLine) 分段读取。`;
  const budget = Math.max(500, maxChars - header.length - 240);

  // Extremely long single/few lines (minified code or one-line JSON): keep an error snippet if present.
  if (totalLines <= 3 && s.length > maxChars) {
    const errAt = s.search(ERROR_LINE_RE);
    const mid = errAt >= 0 ? s.slice(Math.max(0, errAt - 180), Math.min(s.length, errAt + 520)) : '';
    const rest = Math.max(300, budget - mid.length);
    const headLen = Math.max(200, Math.floor(rest * 0.58));
    const tailLen = Math.max(120, Math.floor(rest * 0.28));
    const out = [header, s.slice(0, headLen)];
    if (mid) out.push('… 已省略部分内容，以下是匹配 error/关键字的片段 …', mid);
    out.push(`… 中间省略 ${Math.max(0, s.length - headLen - tailLen - mid.length)} 字符 …`, s.slice(-tailLen));
    return out.join('\n').slice(0, maxChars + 500);
  }

  const ranges = [];
  const addRange = (st, en) => {
    st = Math.max(0, st); en = Math.min(workTotal, en);
    if (st < en) ranges.push([st, en]);
  };

  // 1) Head: about 35% of the char budget
  const headAllow = Math.max(300, Math.floor(budget * 0.35));
  let headEnd = 0, headUsed = 0;
  while (headEnd < workTotal) {
    const cost = renderLine(headEnd).length + 1;
    if (headEnd >= 6 && headUsed + cost > headAllow) break;
    headUsed += cost; headEnd++;
  }
  headEnd = Math.max(1, headEnd);
  addRange(0, headEnd);

  // 2) Tail: about 22% of the char budget
  const tailAllow = Math.max(220, Math.floor(budget * 0.22));
  let tailStart = workTotal, tailUsed = 0;
  while (tailStart > headEnd) {
    const cost = renderLine(tailStart - 1).length + 1;
    if (tailUsed + cost > tailAllow) break;
    tailUsed += cost; tailStart--;
  }
  if (tailStart < workTotal) addRange(tailStart, workTotal);

  // 3) Error / keyword lines with ±1 line context, prioritized before finishing the budget
  const hitIdxs = [];
  const seen = new Set();
  for (let i = 0; i < workTotal; i++) {
    if (ERROR_LINE_RE.test(workLines[i]) && !seen.has(i)) { hitIdxs.push(i); seen.add(i); }
  }
  let errBudget = Math.max(0, budget - headUsed - tailUsed);
  let errUsed = 0;
  const errWindows = [];
  for (const idx of hitIdxs) {
    const st = Math.max(0, idx - 1), en = Math.min(workTotal, idx + 2);
    const last = errWindows[errWindows.length - 1];
    if (last && st <= last[1]) last[1] = Math.max(last[1], en);
    else errWindows.push([st, en]);
  }
  for (const [st, en] of errWindows) {
    let cost = 0;
    for (let i = st; i < en; i++) cost += renderLine(i).length + 1;
    if (errUsed > 0 && errUsed + cost > errBudget) break;
    addRange(st, en);
    errUsed += cost;
  }

  // Merge ranges and emit omission markers with line numbers.
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  const parts = [header];
  let cursor = 0;
  for (const [st, en] of merged) {
    if (st > cursor) parts.push(`… 省略第 ${lineLabels[cursor]}-${lineLabels[st - 1]} 行（共 ${st - cursor} 行）…`);
    for (let i = st; i < en; i++) parts.push(renderLine(i));
    cursor = Math.max(cursor, en);
  }
  if (cursor < workTotal) parts.push(`… 省略第 ${lineLabels[cursor]}-${lineLabels[workTotal - 1]} 行（共 ${workTotal - cursor} 行）…`);
  let out = parts.join('\n');
  if (out.length > maxChars + 600) out = out.slice(0, maxChars) + '\n…【Harness：输出已到上限，请用 read_file 的 startLine/endLine 分段读取】…';
  return out;
}

function safeAndTruncate(text, maxChars, name = '') {
  return smartTruncate(neutralizeExternalText(text), maxChars, name);
}

function isDiagnosticTool(name) {
  return /diagnos|lint|validate|check|体检|诊断|检查/i.test(String(name || ''));
}

function isKeyResult(name, args, result, text) {
  // Key results are never dropped into a generic stub:
  // - write/delete/build results
  // - user refusal / scope block / tool failure
  // - diagnostic/error-like outputs from diagnostic tools
  if (name === 'write_file' || name === 'delete_file' || name === 'build_project') return true;
  if (result && result.ok === false) return true;
  if (result && (result.icon === 'error' || result.icon === 'lock')) return true;
  const title = String(result?.title || '');
  if (/拒绝|阻止|拦截|权限|错误|异常|失败|诊断/.test(title)) return true;
  if (isDiagnosticTool(name)) return true;
  if (STRONG_ERROR_RE.test(String(text || ''))) return true;
  return false;
}

function makeToolMeta(name, args, result, cacheKey = '') {
  const text = typeof result?.text === 'string' ? result.text : JSON.stringify(result?.text ?? '');
  const meta = {
    name: String(name || ''),
    args: args && typeof args === 'object' ? args : {},
    ok: result?.ok !== false,
    title: String(result?.title || ''),
    detail: String(result?.detail || ''),
    icon: String(result?.icon || ''),
    chars: text.length,
    key: isKeyResult(name, args, result, text),
    cacheKey: cacheKey || '',
  };
  return meta;
}

function oneLine(text) {
  return String(text ?? '').replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
}

function summarizeKeyContent(meta, body) {
  const text = neutralizeExternalText(String(body ?? '').trim());
  if (!text) return `${SUMMARY_PREFIX} 此前 ${meta.name || '工具'} 成功执行（无文本结果）`;
  if (text.length <= 520) {
    return `${SUMMARY_PREFIX} 此前关键结果（完整保留）：${oneLine(text)}`;
  }
  const compact = smartTruncate(text, 1200, meta.name || 'key');
  return `${SUMMARY_PREFIX} 此前关键结果（已保留关键行）：\n${compact}`;
}

function summarizeOldToolMessage(m, meta, rawContent) {
  const raw = String(rawContent ?? '');
  let body = raw;
  const inlinePrefixMatch = raw.match(/^\[Harness 工具结果[^\]]*\]\n?/);
  if (inlinePrefixMatch) body = raw.slice(inlinePrefixMatch[0].length);
  // Never resurrect a quoted QZ_CALL directive when re-summarizing; also re-neutralize just in case.
  const text = neutralizeExternalText(body);
  body = text;
  const len = text.length;
  const fallback = `${SUMMARY_STUB_PREFIX}（省略 ${len} 字符）】`;
  if (!meta) return fallback;

  if (meta.key) return summarizeKeyContent(meta, text);

  const project = meta.args?.project ? `${meta.args.project}:` : '';
  const path = String(meta.args?.path || meta.detail || '').trim();

  if (meta.name === 'list_projects') {
    let count = '';
    try { const arr = JSON.parse(text); if (Array.isArray(arr)) count = `：${arr.length} 个项目`; } catch { /* keep */ }
    return `${SUMMARY_PREFIX} 此前已查看所有项目${count}（省略 ${len} 字符）`;
  }
  if (meta.name === 'list_files') {
    let count = '';
    try { const obj = JSON.parse(text); const n = obj?.files?.length; if (Number.isFinite(n)) count = `：${n} 个文件`; } catch { /* keep */ }
    return `${SUMMARY_PREFIX} 此前已列出 ${project || '项目'} 文件${count}（省略 ${len} 字符）`;
  }
  if (meta.name === 'read_file') {
    const lineInfo = text ? `${text.split('\n').length} 行` : '空文件';
    return `${SUMMARY_PREFIX} 此前已读取 ${project}${path || '文件'}（${lineInfo} / ${len} 字符，正文省略，可重新读取或按行范围读取）`;
  }
  if (meta.name === 'visit_url' || /^http_/.test(meta.name)) {
    return `${SUMMARY_PREFIX} 此前${meta.title || meta.name} ${meta.detail || ''}（省略 ${len} 字符）`.replace(/\s+/g, ' ').trim();
  }
  if (meta.name === 'write_file') {
    const verb = /创建/.test(text) ? '已创建' : '已写入';
    return `${SUMMARY_PREFIX} 此前${verb} ${project}${path}（省略 ${len} 字符；${oneLine(text).slice(0, 160)}）`;
  }
  if (meta.name === 'delete_file') {
    return `${SUMMARY_PREFIX} 此前已删除 ${project}${path}（省略 ${len} 字符；${oneLine(text).slice(0, 160)}）`;
  }
  if (meta.name === 'build_project') {
    return `${SUMMARY_PREFIX} 此前已打包 ${meta.title || '项目'} ${meta.detail || ''}（省略 ${len} 字符）`.replace(/\s+/g, ' ').trim();
  }
  return `${SUMMARY_PREFIX} 此前已调用 ${meta.name}（省略 ${len} 字符）`;
}

/* -------------------------------------------------------------------------- */
/* Strict inline QZ_CALL parser (only pure structured output of current turn)  */
/* -------------------------------------------------------------------------- */

function parseJsonMaybe(text) {
  if (typeof text !== 'string') return { ok: true, value: text };
  const s = text.trim();
  if (!s) return { ok: true, value: {} };
  try { return { ok: true, value: JSON.parse(s) }; } catch (e) { return { ok: false, error: e.message || 'JSON 解析失败' }; }
}

function normalizeInlineItems(item, calls) {
  const list = Array.isArray(item) ? item : [item];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const name = String(raw.name || raw.tool || '').trim();
    if (!name) continue;
    let args = raw.args ?? raw.arguments ?? {};
    let error = '';
    if (typeof args === 'string') {
      const p = parseJsonMaybe(args);
      if (p.ok && p.value && typeof p.value === 'object' && !Array.isArray(p.value)) args = p.value;
      else { error = 'args 不是合法的 JSON 对象'; args = {}; }
    } else if (!args || typeof args !== 'object' || Array.isArray(args)) {
      args = {};
    }
    calls.push({ name, args, ...(error ? { error } : {}) });
  }
}

/**
 * Strict parser: the *entire* current model response must be either
 *   - one QZ_CALL: {...} line (or several, one per line), or
 *   - one complete ```qz ...``` fenced JSON block.
 * Mixed prose/code blocks containing QZ_CALL are never executed.
 */
export function parseInlineQzCalls(content) {
  const raw = String(content || '');
  const trimmed = raw.trim();
  const empty = { calls: [], cleanedContent: '' };
  if (!trimmed) return empty;
  const calls = [];

  const wholeFence = trimmed.match(/^```(?:qz|qz-tool|quickzone)\s*\n([\s\S]*?)\n?```$/i);
  if (wholeFence) {
    const body = wholeFence[1].trim();
    const p = parseJsonMaybe(body);
    if (p.ok) {
      normalizeInlineItems(p.value, calls);
      if (calls.length) return { calls, cleanedContent: '' };
    }
    // Allow pure QZ_CALL lines inside a qz fence.
    const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length && lines.every((l) => /^QZ_CALL\s*[:：]\s*\{/.test(l))) {
      for (const line of lines) {
        const m = line.match(/^QZ_CALL\s*[:：]\s*(.+)$/i);
        const q = m && parseJsonMaybe(m[1]);
        if (q && q.ok) normalizeInlineItems(q.value, calls);
      }
      if (calls.length) return { calls, cleanedContent: '' };
    }
    return empty;
  }

  const lines = trimmed.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return empty;
  // Every non-empty line must be a QZ_CALL line (prevents quoted snippets inside prose from being treated as calls).
  if (lines.some((l) => !/^QZ_CALL\s*[:：]\s*\{/.test(l))) return empty;
  for (const line of lines) {
    const m = line.match(/^QZ_CALL\s*[:：]\s*(.+)$/i);
    const p = m && parseJsonMaybe(m[1]);
    if (!p || !p.ok) return empty;
    normalizeInlineItems(p.value, calls);
  }
  return calls.length ? { calls, cleanedContent: '' } : empty;
}

/* -------------------------------------------------------------------------- */
/* Inner call normalization                                                    */
/* -------------------------------------------------------------------------- */

function normalizeInnerCall(call, enabledSet) {
  const rawName = String(call.function?.name || '').trim();
  const rawArgs = call.function?.arguments;
  let parsed = rawArgs;
  if (typeof rawArgs === 'string') {
    const p = parseJsonMaybe(rawArgs);
    if (!p.ok) return { innerName: rawName, innerArgs: {}, parseError: `参数不是合法的 JSON：${String(rawArgs).slice(0, 120)}` };
    parsed = p.value;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = {};
  let innerName = rawName;
  let innerArgs = parsed;
  if (rawName === QZ_TOOL_NAME) {
    innerName = String(parsed.name || '').trim();
    let a = parsed.args ?? {};
    if (typeof a === 'string') {
      const p = parseJsonMaybe(a);
      if (!p.ok) return { innerName, innerArgs: {}, parseError: 'qz_tool.args 不是合法的 JSON 对象' };
      a = p.value;
    }
    innerArgs = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
  }
  if (!innerName) return { innerName, innerArgs, parseError: 'qz_tool 缺少 name 参数' };
  if (!enabledSet.has(innerName)) return { innerName, innerArgs, parseError: `工具「${innerName}」未启用或不存在` };
  return { innerName, innerArgs };
}

/* -------------------------------------------------------------------------- */
/* Context slimming                                                            */
/* -------------------------------------------------------------------------- */

function isInlineToolResultMessage(m) {
  if (!m || m.role !== 'user' || typeof m.content !== 'string') return false;
  return m.content.startsWith('[Harness 工具结果') || m.content.startsWith(SUMMARY_STUB_PREFIX) || m.content.startsWith(SUMMARY_PREFIX);
}

function splitInlinePrefix(content) {
  const m = String(content || '').match(/^(\[Harness 工具结果[^\]]*\]\n?)([\s\S]*)$/);
  return m ? { prefix: m[1], body: m[2] } : { prefix: '', body: String(content || '') };
}

function slimMessages(messages, toolDef, budget, measure, ctx = {}) {
  const metaMap = ctx.metaMap;
  const summarizedKeys = ctx.summarizedKeys;
  let work = messages;
  const over = () => measure(work, toolDef ? [toolDef] : null) > budget;
  if (!over()) return work;

  const isToolLike = (m) => !!(m && (m.role === 'tool' || isInlineToolResultMessage(m)));
  const metaOf = (m) => metaMap?.get(m) || null;
  const setWorkMessage = (idx, newMsg, meta) => {
    // clone + keep metadata in the WeakMap side table
    work[idx] = newMsg;
    if (meta) metaMap?.set(newMsg, meta);
  };

  // 1) Replace older tool results with one-line summaries, keeping the latest 2 full.
  const toolIdxs = [];
  work.forEach((m, i) => { if (isToolLike(m)) toolIdxs.push(i); });
  const keepIdxs = new Set(toolIdxs.slice(-2));
  if (toolIdxs.length > 2) {
    for (const i of toolIdxs) {
      if (keepIdxs.has(i)) continue;
      const m = work[i];
      const meta = metaOf(m);
      if (meta?.cacheKey) summarizedKeys?.add(meta.cacheKey);
      if (typeof m.content === 'string' && (m.content.startsWith(SUMMARY_PREFIX) || m.content.startsWith(SUMMARY_STUB_PREFIX))) continue;
      const summary = summarizeOldToolMessage(m, meta, m.content);
      const prefix = m.role === 'user' ? splitInlinePrefix(m.content).prefix : '';
      const nextMsg = { ...m, content: prefix ? `${prefix}${summary}` : summary };
      setWorkMessage(i, nextMsg, meta ? { ...meta, summarized: true } : null);
    }
    if (!over()) return work;
  }

  // 2) Shrink oversized / still-recent tool outputs line-aware until the budget fits.
  //    Key results (writes, refusals, diagnostics, blocks) get a higher floor so they are preserved first.
  for (const cap of [5200, 3600, 2400, 1400]) {
    if (!over()) return work;
    let capped = false;
    for (let i = 0; i < work.length; i++) {
      const m = work[i];
      if (!isToolLike(m) || typeof m.content !== 'string') continue;
      const meta = metaOf(m);
      if (meta?.summarized || m.content.startsWith(SUMMARY_PREFIX) || m.content.startsWith(SUMMARY_STUB_PREFIX)) continue;
      const effectiveCap = meta?.key ? Math.max(cap, 1800) : cap;
      if (m.content.length <= effectiveCap) continue;
      const { prefix, body } = m.role === 'user' ? splitInlinePrefix(m.content) : { prefix: '', body: m.content };
      const truncated = smartTruncate(body, effectiveCap, meta?.name || '');
      const nextMsg = { ...m, content: prefix ? `${prefix}\n${truncated}` : truncated };
      setWorkMessage(i, nextMsg, meta);
      capped = true;
    }
    if (!capped) break;
  }
  if (!over()) return work;

  // 3) Drop oldest plain history before the current user message (never drop system / current turn tool chain).
  while (over()) {
    let lastUser = -1;
    for (let i = work.length - 1; i >= 0; i--) {
      if (work[i].role === 'user' && !isInlineToolResultMessage(work[i]) && !metaOf(work[i])) { lastUser = i; break; }
    }
    if (lastUser <= 1) break;
    let drop = -1;
    for (let i = 1; i < lastUser; i++) {
      if ((work[i].role === 'user' || work[i].role === 'assistant') && !metaOf(work[i])) { drop = i; break; }
    }
    if (drop < 0) break;
    work = [...work.slice(0, drop), ...work.slice(drop + 1)];
  }
  return work;
}

function joinText(a, b) {
  const left = String(a || '').trim();
  const right = String(b || '').trim();
  if (!left) return right;
  if (!right) return left;
  return `${left}\n\n${right}`;
}

/* -------------------------------------------------------------------------- */
/* Public engine entry                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Run one Harness frugal-tier turn.
 *
 * @returns {Promise<{text:string, fallback:boolean, limit:object|null}>}
 */
function defaultMeasure(msgs, defs) {
  try {
    const raw = JSON.stringify(msgs || []) + (defs && defs.length ? JSON.stringify(defs) : '');
    return Math.ceil(String(raw || '').length / 3);
  } catch { return 0; }
}

export async function runFrugalHarness(opts) {
  const {
    messages, toolDefs = [], complete, measure = defaultMeasure, executeTool,
    onDelta, getContent, onReplaceContent, onUsage, onCacheHit, onStats, signal,
    getReadVersion, onFallbackNeeded, onLimit,
    contextBudget = 3200, maxRounds = 6, maxToolCalls = 12,
    maxOutputTokens = 1200, toolResultChars = 9000, maxTextContinuations = 2,
  } = opts;

  const enabledNames = (toolDefs || []).map((d) => d?.function?.name).filter(Boolean);
  const enabledSet = new Set(enabledNames);
  const qzDef = buildQzToolDef(enabledNames);
  const history = messages.slice();
  const metaMap = new WeakMap(); // message object -> { name, args, ok, key, cacheKey, ... }
  const summarizedKeys = new Set(); // cache keys whose original content is no longer fully in messages
  const readCache = new Map(); // cacheKey -> raw sanitized result text (versioned)
  const completed = []; // executed/cached calls of this turn (for idempotent classic fallback)
  let stableText = String(getContent?.() || '');
  let inlineMode = false;
  let totalCalls = 0;
  let limitHit = false;
  let limitReason = '';
  let fallbackNeeded = false;
  let continuationCount = 0;
  const stats = { engine: HARNESS_ENGINE_ID, tier: HARNESS_TIER_FRUGAL, rounds: 0, toolCalls: 0, inlineMode: false, pruned: 0, cacheHits: 0, truncated: 0, budget: contextBudget };

  const replaceContent = (text) => { if (typeof onReplaceContent === 'function') onReplaceContent(text); };
  const currentText = () => String(getContent?.() || '');
  const failToStandard = (reason) => {
    fallbackNeeded = true;
    onFallbackNeeded?.(reason || 'length');
    return { text: '', fallback: true, limit: null, completed: completed.slice() };
  };

  const pushToolMessage = (role, fields, text, meta) => {
    const msg = { role, ...fields, content: text };
    history.push(msg);
    if (meta) metaMap.set(msg, meta);
    return msg;
  };

  const readVersionKey = (name, args) => {
    if (!PROJECT_READ_TOOLS.has(name)) return '';
    const version = typeof getReadVersion === 'function' ? String(getReadVersion(name, args) || '') : '';
    // getReadVersion returns a canonical scope string (resolved project id + path + range + content/version hash),
    // so project name vs project id for the same project share one cache entry.
    return version ? `${name}|${version}` : '';
  };

  const runOneCall = async (call, enabledSetLocal) => {
    if (totalCalls >= maxToolCalls) {
      limitHit = true;
      limitReason = 'max_tool_calls';
      return { ok: false, limitBlocked: true, text: `【Harness 本轮已达到工具调用上限 ${maxToolCalls}，剩余操作暂停，等待用户选择继续 / 切正常档 / 停止】`, title: '达到本轮工具调用上限', detail: `${maxToolCalls} 次`, icon: 'lock' };
    }
    const norm = normalizeInnerCall(call, enabledSetLocal);
    if (norm.parseError) {
      return { ok: false, text: norm.parseError, title: 'Harness 参数错误', detail: norm.innerName || call.function?.name || '', icon: 'error' };
    }
    totalCalls++;
    stats.toolCalls = totalCalls;
    try {
      const result = await executeTool(norm.innerName, norm.innerArgs);
      return result || { ok: false, text: '工具没有返回结果', title: norm.innerName, icon: 'error' };
    } catch (e) {
      return { ok: false, text: `工具执行出错：${(e && e.message) || e}`, title: '工具执行出错', detail: norm.innerName, icon: 'error' };
    }
  };

  const callCompletion = async (useTools, extraOptions = {}) => {
    const tools = useTools && qzDef ? [qzDef] : undefined;
    const apiMessages = slimMessages(history, useTools ? qzDef : null, Math.max(900, Number(contextBudget) || 3200), measure, { metaMap, summarizedKeys });
    if (apiMessages.length < history.length) stats.pruned += history.length - apiMessages.length;
    const res = await complete({
      messages: apiMessages,
      tools,
      maxTokens: maxOutputTokens,
      temperature: useTools ? 0.25 : 0.2,
      signal,
      ...extraOptions,
      onDelta: (d) => {
        if (!d) return;
        onDelta?.(d);
      },
    });
    onUsage?.(res, apiMessages, tools || null);
    return res;
  };

  /** Execute one normalized inner tool call with versioned readonly cache + per-round dedupe. */
  const executeInner = async ({ name, args, parseError, call, roundSeen, enabledSetLocal }) => {
    if (parseError) return { result: { ok: false, text: parseError, title: 'Harness 参数错误', detail: name || call?.function?.name || '', icon: 'error' } };
    const perRoundKey = `${name}|${JSON.stringify(args || {})}`;
    if (READ_ONLY_TOOLS.has(name) && roundSeen.has(perRoundKey)) {
      const result = { ok: true, text: '【Harness 已跳过本轮重复的只读调用，结果见前一个同名工具返回】', title: '重复调用已跳过', detail: name, icon: 'history' };
      onCacheHit?.(name, args || {}, result);
      return { result, cacheKey: '' };
    }

    const versionKey = readVersionKey(name, args);
    if (versionKey && readCache.has(versionKey)) {
      const cachedRaw = readCache.get(versionKey);
      stats.cacheHits++;
      const wasSummarized = summarizedKeys.has(versionKey);
      const hitText = wasSummarized
        ? `【Harness 缓存命中：${name} 的项目/文件版本未变，原存储内容已摘要，重新附上】\n${cachedRaw}`
        : `【Harness 缓存命中：${name} 的项目/文件版本未变，结果与上文相同（省略 ${cachedRaw.length} 字符）】`;
      const result = { ok: true, text: hitText, title: '缓存命中（版本未变）', detail: name, icon: 'history' };
      onCacheHit?.(name, args || {}, result);
      if (READ_ONLY_TOOLS.has(name)) roundSeen.add(perRoundKey);
      completed.push({ name, args: args || {}, result, cached: true });
      return { result, cacheKey: versionKey, cachedRaw };
    }

    const result = await runOneCall(call, enabledSetLocal);
    if (READ_ONLY_TOOLS.has(name)) roundSeen.add(perRoundKey);
    if (!result?.limitBlocked) completed.push({ name, args: args || {}, result });
    if (versionKey && result && result.ok !== false) {
      const raw = typeof result.text === 'string' ? neutralizeExternalText(result.text) : JSON.stringify(result.text ?? '');
      readCache.set(versionKey, raw.slice(0, 60000));
    }
    return { result, cacheKey: versionKey };
  };

  for (let round = 0; round < maxRounds; round++) {
    stats.rounds = round + 1;
    const useTools = !inlineMode && !!qzDef;
    if (round === 0) replaceContent(stableText);
    let res;
    try {
      res = await callCompletion(useTools);
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw e;
    }

    const finishReason = String(res.finishReason || '').toLowerCase();
    const streamed = currentText().slice(stableText.length);
    const rawText = typeof res.content === 'string' && res.content !== '' ? res.content : streamed;
    const outerCalls = Array.isArray(res.toolCalls) && res.toolCalls.length ? res.toolCalls : null;

    // --- finish_reason = length: never write half files / never execute truncated tool calls ---
    if (finishReason === 'length') {
      stats.truncated++;
      const looksLikeInlineCall = /QZ_CALL\s*[:：]/i.test(String(rawText || streamed || ''));
      if (outerCalls || looksLikeInlineCall) {
        // Truncated function/tool arguments are unsafe to execute; fall back to the classic engine for this turn.
        return failToStandard(outerCalls ? 'length_tool_call' : 'length_inline_call');
      }
      // Plain text answer got truncated: auto-continue from where it stopped (bounded), otherwise fall back.
      if (continuationCount < maxTextContinuations) {
        continuationCount++;
        const partial = String(rawText || streamed || '').trim();
        if (partial) {
          // Concatenate directly (no artificial blank line) so streamed continuations read naturally.
          stableText = `${stableText}${partial}`;
          replaceContent(stableText);
          history.push({ role: 'assistant', content: partial });
        }
        history.push({ role: 'user', content: '上一条回复因输出长度限制被截断。请从截断处继续输出剩余内容，不要重复已输出的部分，不要调用工具。' });
        continue;
      }
      return failToStandard('length_text_repeat');
    }

    let inlineCalls = null;
    if (!outerCalls) {
      const parsed = parseInlineQzCalls(rawText || streamed);
      if (parsed.calls.length) {
        inlineCalls = parsed.calls;
        inlineMode = true;
      }
    }
    stats.inlineMode = inlineMode;

    if (!outerCalls && !inlineCalls) {
      const finalText = currentText() || rawText || streamed || '';
      onStats?.({ ...stats });
      return { text: finalText, fallback: false, limit: null };
    }

    // A qz_tool call (structured or strict inline) is still gated by enabledSet and AIAssistant._runTool permissions.
    if (outerCalls) {
      const narration = String(res.content ?? streamed ?? '').trim();
      if (narration) stableText = joinText(stableText, narration);
      replaceContent(stableText);
      history.push({ role: 'assistant', content: res.content || '', tool_calls: outerCalls });

      const roundSeen = new Set();
      for (const call of outerCalls) {
        const peek = normalizeInnerCall(call, enabledSet);
        let out;
        if (!peek.parseError) {
          out = await executeInner({ name: peek.innerName, args: peek.innerArgs, parseError: '', call, roundSeen, enabledSetLocal: enabledSet });
        } else {
          out = { result: await runOneCall(call, enabledSet), cacheKey: '' };
        }
        const result = out.result;
        const raw = typeof result.text === 'string' ? result.text : JSON.stringify(result.text ?? '');
        const cacheKey = out.cacheKey || '';
        const meta = makeToolMeta(peek.innerName || call.function?.name, peek.innerArgs || {}, result, cacheKey);
        const safeText = safeAndTruncate(raw, toolResultChars, meta.name);
        pushToolMessage('tool', { tool_call_id: call.id }, safeText, meta);
      }
      onStats?.({ ...stats });
      if (limitHit) break;
      continue;
    }

    // Strict inline fallback mode (plain text QZ_CALL protocol)
    // Pure inline-call output has no narration; clear the QZ_CALL lines from the live bubble.
    replaceContent(stableText);
    history.push({ role: 'assistant', content: String(rawText || streamed || '').trim() });

    const roundSeen = new Set();
    for (const item of inlineCalls) {
      const fakeCall = {
        id: `qz_inline_${Date.now()}_${totalCalls}`,
        type: 'function',
        function: { name: QZ_TOOL_NAME, arguments: JSON.stringify({ name: item.name, args: item.args || {} }) },
      };
      const out = await executeInner({ name: item.name, args: item.args || {}, parseError: item.error || '', call: fakeCall, roundSeen, enabledSetLocal: enabledSet });
      const result = out.result;
      const raw = typeof result.text === 'string' ? result.text : JSON.stringify(result.text ?? '');
      const cacheKey = out.cacheKey || '';
      const meta = makeToolMeta(item.name, item.args || {}, result, cacheKey);
      const safeText = safeAndTruncate(raw, toolResultChars, meta.name);
      pushToolMessage('user', {}, `[Harness 工具结果 ${item.name}]\n${safeText}`, meta);
    }
    onStats?.({ ...stats });
    if (limitHit) break;
  }

  // Graceful exit: summarize progress + offer continue / standard engine / stop.
  if (!limitHit) limitReason = 'max_rounds';
  const limitInfo = {
    tier: HARNESS_TIER_FRUGAL,
    reason: limitReason || 'max_rounds',
    rounds: Math.min(stats.rounds, maxRounds),
    toolCalls: totalCalls,
    maxRounds,
    maxToolCalls,
  };
  onLimit?.(limitInfo);

  try {
    const finalMessages = slimMessages(history, null, Math.max(900, Number(contextBudget) || 3200), measure, { metaMap, summarizedKeys });
    const res = await complete({
      messages: [
        ...finalMessages,
        {
          role: 'user',
          content: `Harness 节俭档本轮已暂停（${limitInfo.rounds}/${maxRounds} 轮，${totalCalls}/${maxToolCalls} 次工具调用）。请用简洁中文汇总：已完成的关键操作/文件改动、当前进度、未完成事项和建议下一步；不要再调用工具。用户随后可选择「继续」（放宽到 10 轮 / 24 次调用）、「切正常档」或「停止」。`,
        },
      ],
      tools: undefined,
      maxTokens: Math.min(maxOutputTokens, 900),
      temperature: 0.2,
      signal,
      onDelta: (d) => { if (d) onDelta?.(d); },
    });
    onUsage?.(res, finalMessages, null);
    const text = currentText();
    return { text: text || stableText || '已达到 Harness 节俭档单轮执行上限。', fallback: false, limit: limitInfo };
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    const text = currentText();
    return { text: text || stableText || '已达到 Harness 节俭档单轮执行上限。', fallback: false, limit: limitInfo };
  }

}

/* -------------------------------------------------------------------------- */
/* Unified Harness · normal tier (full Toolcall JSON, full history)            */
/* -------------------------------------------------------------------------- */

function canonJson(v) {
  if (Array.isArray(v)) return v.map(canonJson);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canonJson(v[k]);
    return out;
  }
  return v;
}

function normalToolSig(name, args) {
  return `${name}|${JSON.stringify(canonJson(args || {}))}`;
}

function fallbackObservations(fallbackCtx) {
  const prior = new Map();
  const lines = [];
  for (const item of (fallbackCtx?.completed || [])) {
    if (!item || !item.name) continue;
    const result = item.result && typeof item.result === 'object' ? item.result : { ok: true, text: String(item.result ?? '') };
    const sig = normalToolSig(item.name, item.args || {});
    if (prior.has(sig)) continue;
    prior.set(sig, result);
    const rawText = typeof result.text === 'string' ? result.text : JSON.stringify(result.text ?? '');
    const brief = smartTruncate(rawText, 1200, item.name);
    const argBrief = JSON.stringify(item.args || {}).slice(0, 220);
    lines.push(`${lines.length + 1}. ${item.name}(${argBrief}) → ${result.title ? '[' + result.title + (result.detail ? ' ' + result.detail : '') + '] ' : ''}${brief}`);
  }
  return { prior, lines };
}

/**
 * Run one Harness normal-tier turn.
 * Absorbs the original Neo standard engine loop: full tool definitions, full history,
 * no aggressive output cap (unless maxOutputTokens explicitly provided), complete tool results.
 * Also supports strict QZ_CALL text fallback with injection neutralization.
 */
export async function runHarnessNormal(opts) {
  const {
    messages, toolDefs = [], complete, executeTool,
    onDelta, getContent, onReplaceContent, onUsage, onStats, signal,
    onDuplicate, fallbackContext = null,
    maxRounds = 8, maxToolCalls = 64, maxOutputTokens = 0, temperature,
    toolResultChars = 16000, maxTextContinuations = 2,
  } = opts || {};

  const enabledNames = (toolDefs || []).map((d) => d?.function?.name).filter(Boolean);
  const enabledSet = new Set(enabledNames);
  const history = (messages || []).slice();
  let stableText = String(getContent?.() || '');
  let inlineMode = false;
  let totalCalls = 0;
  let continuationCount = 0;
  let limitHit = false;
  const stats = { engine: HARNESS_ENGINE_ID, tier: HARNESS_TIER_NORMAL, rounds: 0, toolCalls: 0, inlineMode: false, truncated: 0 };

  const replaceContent = (text) => { if (typeof onReplaceContent === 'function') onReplaceContent(text); };
  const currentText = () => String(getContent?.() || '');
  const failSafeTruncated = (note) => {
    replaceContent(stableText);
    return {
      text: stableText || note,
      fallback: false,
      limit: null,
      truncated: true,
      completed: [],
    };
  };

  const { prior: priorDone, lines: obsLines } = fallbackObservations(fallbackContext);
  if (fallbackContext) {
    let note = '\n\n【Harness 节俭档截断回退说明】上一轮由节俭档处理时输出因长度限制被截断，被截断的工具调用已丢弃、没有执行。请基于以下本轮已完成步骤的正确观察结果继续；这些步骤已实际执行，不要重复调用相同参数的工具，修改文件前先核对当前项目状态。';
    if (obsLines.length) note += `\n【本轮已完成步骤（已实际执行，请勿重复）】\n${obsLines.join('\n')}`;
    else note += '\n【本轮已完成步骤】暂无已执行的工具步骤，请从头核对并继续。';
    if (history[0]?.role === 'system') history[0] = { ...history[0], content: String(history[0].content || '') + note };
    else history.unshift({ role: 'system', content: `你是 Neo Assistant，当前由统一的 Harness 引擎（正常档）驱动。${note}` });
  }

  const runNormalCall = async (name, args, call, toolCallId) => {
    // 1) Already executed by frugal tier before fallback: reuse observation, never re-run.
    const sig = normalToolSig(name, args || {});
    if (priorDone.has(sig)) {
      const result = priorDone.get(sig);
      onDuplicate?.(name, args || {}, result);
      return { result, duplicate: true };
    }
    // 2) Tool call budget (normal tier keeps original high ceiling).
    if (totalCalls >= maxToolCalls) {
      limitHit = true;
      return { result: { ok: false, limitBlocked: true, text: `【Harness 正常档本轮已达到工具调用上限 ${maxToolCalls}】`, title: '达到本轮工具调用上限', detail: `${maxToolCalls} 次`, icon: 'lock' } };
    }
    totalCalls++;
    stats.toolCalls = totalCalls;
    try {
      const result = await executeTool(name, args || {});
      return { result: result || { ok: false, text: '工具没有返回结果', title: name, icon: 'error' } };
    } catch (e) {
      return { result: { ok: false, text: `工具执行出错：${(e && e.message) || e}`, title: '工具执行出错', detail: name, icon: 'error' } };
    }
  };

  for (let round = 0; round < maxRounds; round++) {
    stats.rounds = round + 1;
    if (round === 0) replaceContent(stableText);
    const tools = !inlineMode && toolDefs.length ? toolDefs : undefined;
    const req = {
      messages: history,
      tools,
      ...(maxOutputTokens > 0 ? { maxTokens: maxOutputTokens } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      signal,
      onDelta: (d) => { if (d) onDelta?.(d); },
    };
    const res = await complete(req);
    onUsage?.(res, history, tools || null);

    const finishReason = String(res.finishReason || '').toLowerCase();
    const streamed = currentText().slice(stableText.length);
    const rawText = typeof res.content === 'string' && res.content !== '' ? res.content : streamed;
    const outerCalls = Array.isArray(res.toolCalls) && res.toolCalls.length ? res.toolCalls : null;

    // Never execute a truncated tool call / inline directive, even in normal tier.
    if (finishReason === 'length') {
      stats.truncated++;
      const looksLikeInlineCall = /QZ_CALL\s*[:：]/i.test(String(rawText || streamed || ''));
      if (outerCalls || looksLikeInlineCall) {
        return failSafeTruncated('模型输出达到服务端长度上限，被截断的工具调用未执行。请重试，或切换到节俭档让 Harness 自动回退正常档重试。');
      }
      if (continuationCount < maxTextContinuations) {
        continuationCount++;
        const partial = String(rawText || streamed || '').trim();
        if (partial) {
          stableText = `${stableText}${partial}`;
          replaceContent(stableText);
          history.push({ role: 'assistant', content: partial });
        }
        history.push({ role: 'user', content: '上一条回复因输出长度限制被截断。请从截断处继续输出剩余内容，不要重复已输出的部分，不要调用工具。' });
        continue;
      }
      return failSafeTruncated('模型输出达到服务端长度上限。');
    }

    let inlineCalls = null;
    if (!outerCalls) {
      const parsed = parseInlineQzCalls(rawText || streamed);
      if (parsed.calls.length) {
        inlineCalls = parsed.calls;
        inlineMode = true;
      }
    }
    stats.inlineMode = inlineMode;

    if (!outerCalls && !inlineCalls) {
      onStats?.({ ...stats });
      return { text: currentText() || rawText || streamed || '', fallback: false, limit: null };
    }

    if (outerCalls) {
      const narration = String(res.content ?? streamed ?? '').trim();
      if (narration) stableText = joinText(stableText, narration);
      replaceContent(stableText);
      history.push({ role: 'assistant', content: res.content || '', tool_calls: outerCalls });
      for (const call of outerCalls) {
        const peek = normalizeInnerCall(call, enabledSet);
        let result;
        if (peek.parseError) {
          result = { ok: false, text: peek.parseError, title: 'Harness 参数错误', detail: peek.innerName || call.function?.name || '', icon: 'error' };
        } else {
          const out = await runNormalCall(peek.innerName, peek.innerArgs, call, call.id);
          result = out.result;
        }
        const raw = typeof result.text === 'string' ? result.text : JSON.stringify(result.text ?? '');
        // Preserve complete results in normal tier; only neutralize fake QZ_CALL directives inside untrusted output.
        const safe = neutralizeExternalText(raw);
        history.push({ role: 'tool', tool_call_id: call.id, content: safe });
      }
      onStats?.({ ...stats });
      if (limitHit) break;
      continue;
    }

    // Strict inline fallback mode (plain-text QZ_CALL protocol, e.g. API rejects tools).
    replaceContent(stableText);
    history.push({ role: 'assistant', content: String(rawText || streamed || '').trim() });
    for (const item of inlineCalls) {
      let result;
      if (item.error) {
        result = { ok: false, text: item.error, title: 'Harness 参数错误', detail: item.name || '', icon: 'error' };
      } else {
        const out = await runNormalCall(item.name, item.args || {}, null, '');
        result = out.result;
      }
      const raw = typeof result.text === 'string' ? result.text : JSON.stringify(result.text ?? '');
      const safe = safeAndTruncate(neutralizeExternalText(raw), toolResultChars, item.name || '');
      history.push({ role: 'user', content: `[Harness 工具结果 ${item.name}]\n${safe}` });
    }
    onStats?.({ ...stats });
    if (limitHit) break;
  }

  return {
    text: currentText() || stableText || '已达到单次任务的最大工具调用轮数。',
    fallback: false,
    limit: null,
  };
}

/**
 * Unified Harness entry. tier: 'normal' (default) | 'frugal'.
 */
export async function runHarness(opts = {}) {
  const tier = opts.tier === HARNESS_TIER_FRUGAL ? HARNESS_TIER_FRUGAL : HARNESS_TIER_NORMAL;
  if (tier === HARNESS_TIER_FRUGAL) return runFrugalHarness(opts);
  return runHarnessNormal(opts);
}

// Legacy export kept for callers/tests of the frugal implementation.
export const runQuickZone = runFrugalHarness;
