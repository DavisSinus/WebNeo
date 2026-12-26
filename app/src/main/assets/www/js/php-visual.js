// WebNeo · PHP visual-editing bridge.
//
// A PHP page is produced by executing templates, so the rendered DOM is not the source file.
// For visual editing we inject a marker attribute (`data-webneo-phpsrc="<file>::<n>"`) into
// start tags that live in static inline HTML (outside <?php … ?> blocks) of every .php file.
// The marker survives into the rendered page, letting the visual editor map edited elements
// back to their exact opening tag in the PHP source. Edits are then written into that static
// tag / static text only — PHP blocks, echo output and dynamic values are never overwritten.

export const PHP_SRC_ATTR = 'data-webneo-phpsrc';

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function skipPhp(source, i) {
  if (source.startsWith('<?', i)) {
    const end = source.indexOf('?>', i + 2);
    return end < 0 ? source.length : end + 2;
  }
  return -1;
}

/**
 * Add temporary source markers to start tags in static HTML portions of one PHP file.
 * Returns the instrumented source plus a list of tags with offsets into the ORIGINAL source.
 */
export function instrumentPhpSource(source, relPath = '') {
  const text = String(source ?? '');
  const inserts = [];
  const tags = [];
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('<?', i)) { i = skipPhp(text, i); continue; }
    if (text.startsWith('<!--', i)) {
      const e = text.indexOf('-->', i + 4);
      i = e < 0 ? text.length : e + 3;
      continue;
    }
    if (text[i] !== '<' || !/[A-Za-z]/.test(text[i + 1] || '')) { i++; continue; }
    let k = i + 1;
    while (k < text.length && /[A-Za-z0-9:_-]/.test(text[k])) k++;
    const tagName = text.slice(i + 1, k);
    let j = k;
    let quote = null;
    let end = -1;
    while (j < text.length) {
      if (text.startsWith('<?', j)) { j = skipPhp(text, j); continue; }
      const ch = text[j];
      if (quote) {
        if (ch === quote) quote = null;
        j++;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; j++; continue; }
      if (ch === '>') { end = j; break; }
      j++;
    }
    if (end < 0) break;
    const raw = text.slice(i, end + 1);
    const selfClosing = /\/\s*>$/.test(raw);
    let insertAt = end;
    if (selfClosing) {
      const slash = text.lastIndexOf('/', end);
      if (slash > i) insertAt = slash;
    }
    const id = `${encodeURIComponent(relPath)}::${tags.length}`;
    inserts.push({ at: insertAt, text: ` ${PHP_SRC_ATTR}="${id}"` });
    tags.push({
      id, relPath, tagName: tagName.toLowerCase(),
      start: i, end: end + 1,
      isVoid: selfClosing || VOID_TAGS.has(tagName.toLowerCase()),
    });
    i = end + 1;
    if (/^(script|style)$/i.test(tagName) && !selfClosing) {
      const close = new RegExp(`</${tagName}\\s*>`, 'i').exec(text.slice(i));
      i = close ? i + close.index + close[0].length : text.length;
    }
  }
  let out = '';
  let last = 0;
  for (const ins of inserts) {
    out += text.slice(last, ins.at) + ins.text;
    last = ins.at;
  }
  out += text.slice(last);
  return { source: out, tags };
}

/** Copy of the project with every .php file instrumented for a visual-mode run. */
export function instrumentPhpVisualProject(project) {
  const files = {};
  const src = project?.files || {};
  for (const [p, v] of Object.entries(src)) {
    files[p] = /\.php$/i.test(p) && typeof v === 'string'
      ? instrumentPhpSource(v, p).source
      : v;
  }
  return { ...project, files };
}

function escapeAttr(v) {
  return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeText(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function parseBody(html) {
  const doc = new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${html || ''}</body></html>`, 'text/html');
  return doc.body;
}

function collectMarked(body) {
  const map = new Map();
  if (!body) return map;
  for (const el of body.querySelectorAll(`[${PHP_SRC_ATTR}]`)) {
    const id = el.getAttribute(PHP_SRC_ATTR);
    if (id && !map.has(id)) map.set(id, el);
  }
  return map;
}

function diffAttrs(beforeEl, afterEl) {
  const ops = [];
  const isInternal = (name) => name.toLowerCase().startsWith('data-webneo');
  const a = new Map();
  for (const at of beforeEl.attributes) if (!isInternal(at.name)) a.set(at.name, at.value);
  const b = new Map();
  for (const at of afterEl.attributes) if (!isInternal(at.name)) b.set(at.name, at.value);
  for (const [name, value] of b) if (!a.has(name) || a.get(name) !== value) ops.push({ name, value });
  for (const name of a.keys()) if (!b.has(name)) ops.push({ name, value: null });
  return ops;
}

function applyAttrOp(openTag, op) {
  const end = openTag.lastIndexOf('>');
  if (end < 0) return { ok: false, tag: openTag };
  const nameEsc = op.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\s+${nameEsc}(?:\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+)))?`, 'i');
  const m = re.exec(openTag.slice(0, end));
  if (op.value === null) {
    if (!m) return { ok: true, tag: openTag };
    if (m[0].includes('<?')) return { ok: false, tag: openTag };
    return { ok: true, tag: openTag.slice(0, m.index) + openTag.slice(m.index + m[0].length) };
  }
  const val = escapeAttr(op.value);
  if (m) {
    if (m[0].includes('<?')) return { ok: false, tag: openTag };
    const replacement = ` ${op.name}="${val}"`;
    return { ok: true, tag: openTag.slice(0, m.index) + replacement + openTag.slice(m.index + m[0].length) };
  }
  let insertAt = end;
  if (/\/\s*>$/.test(openTag)) {
    const slash = openTag.lastIndexOf('/', end);
    if (slash >= 0) insertAt = slash;
  }
  return { ok: true, tag: openTag.slice(0, insertAt) + ` ${op.name}="${val}"` + openTag.slice(insertAt) };
}

/** Find the matching closing tag for an element in source (skips PHP blocks & comments). */
function findClosingTag(source, from, tagName) {
  const nameEsc = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const openRe = new RegExp(`^<${nameEsc}(?=[\\s/>])`, 'i');
  const closeRe = new RegExp(`^</${nameEsc}\\s*>`, 'i');
  let i = from;
  let depth = 1;
  while (i < source.length) {
    if (source.startsWith('<?', i)) { i = skipPhp(source, i); continue; }
    if (source.startsWith('<!--', i)) {
      const e = source.indexOf('-->', i + 4);
      i = e < 0 ? source.length : e + 3;
      continue;
    }
    if (source[i] !== '<') { i++; continue; }
    const close = closeRe.exec(source.slice(i));
    if (close) {
      depth--;
      if (depth === 0) return { start: i, end: i + close[0].length };
      i += close[0].length;
      continue;
    }
    const open = openRe.exec(source.slice(i));
    if (open) {
      let j = i + open[0].length;
      let quote = null;
      let end = -1;
      while (j < source.length) {
        if (source.startsWith('<?', j)) { j = skipPhp(source, j); continue; }
        const ch = source[j];
        if (quote) { if (ch === quote) quote = null; j++; continue; }
        if (ch === '"' || ch === "'") { quote = ch; j++; continue; }
        if (ch === '>') { end = j; break; }
        j++;
      }
      if (end < 0) return null;
      if (!/\/\s*>$/.test(source.slice(i, end + 1))) depth++;
      i = end + 1;
      continue;
    }
    i++;
  }
  return null;
}

/**
 * Write visual-editor changes (before/after clean body HTML with source markers) back into the
 * PHP source files. Only static tags/text are patched; anything PHP-generated is reported as rejected.
 * Returns { updated: { [path]: newSource } | null, rejected: string[] }.
 */
export function patchPhpVisualFiles(files, beforeHtml, afterHtml) {
  const beforeMap = collectMarked(parseBody(beforeHtml));
  const afterMap = collectMarked(parseBody(afterHtml));
  const opsByFile = new Map();
  const rejected = [];

  for (const [id, aEl] of afterMap) {
    const bEl = beforeMap.get(id);
    if (!bEl) continue;
    const cut = id.lastIndexOf('::');
    if (cut < 0) continue;
    const relPath = decodeURIComponent(id.slice(0, cut));
    const attrOps = diffAttrs(bEl, aEl);
    let textOp = null;
    if (!bEl.children.length && !aEl.children.length && bEl.textContent !== aEl.textContent) {
      textOp = aEl.textContent;
    }
    // Structural changes (children added/removed/replaced) are not patchable into PHP source.
    if (aEl.children.length !== bEl.children.length) {
      rejected.push(`「${relPath}」中的 ${aEl.tagName.toLowerCase()} 结构发生了变化，PHP 页面暂不支持结构编辑`);
      continue;
    }
    if (!attrOps.length && textOp === null) continue;
    if (!opsByFile.has(relPath)) opsByFile.set(relPath, []);
    opsByFile.get(relPath).push({ id, tagName: aEl.tagName.toLowerCase(), attrOps, textOp });
  }

  if (!opsByFile.size) return { updated: null, rejected };
  const updated = {};
  for (const [relPath, ops] of opsByFile) {
    let source = String(files?.[relPath] ?? '');
    const { tags } = instrumentPhpSource(source, relPath);
    const tagById = new Map(tags.map((t) => [t.id, t]));
    ops.sort((a, b) => {
      const ta = tagById.get(a.id), tb = tagById.get(b.id);
      return (tb ? tb.start : -1) - (ta ? ta.start : -1);
    });
    let changed = false;
    for (const op of ops) {
      const tag = tagById.get(op.id);
      if (!tag) continue;
      let openTag = source.slice(tag.start, tag.end);
      let attrOk = true;
      for (const ao of op.attrOps) {
        const res = applyAttrOp(openTag, ao);
        if (!res.ok) {
          attrOk = false;
          rejected.push(`「${relPath}」中的 ${tag.tagName} 属性来自 PHP 动态输出，无法保存`);
        } else {
          openTag = res.tag;
        }
      }
      if (op.textOp !== null) {
        if (tag.isVoid) continue;
        const close = findClosingTag(source, tag.end, tag.tagName);
        if (!close) {
          rejected.push(`「${relPath}」中的 ${tag.tagName} 结构无法定位，已跳过文字修改`);
          if (attrOk && openTag !== source.slice(tag.start, tag.end)) {
            source = source.slice(0, tag.start) + openTag + source.slice(tag.end);
            changed = true;
          }
          continue;
        }
        const inner = source.slice(tag.end, close.start);
        if (inner.includes('<') || inner.includes('<?')) {
          rejected.push(`「${relPath}」中的 ${tag.tagName} 含 PHP 动态内容，只能修改样式/属性，文字未保存`);
          if (attrOk && openTag !== source.slice(tag.start, tag.end)) {
            source = source.slice(0, tag.start) + openTag + source.slice(tag.end);
            changed = true;
          }
          continue;
        }
        const replacement = openTag + escapeText(op.textOp) + source.slice(close.start, close.end);
        source = source.slice(0, tag.start) + replacement + source.slice(close.end);
        changed = true;
      } else if (attrOk && openTag !== source.slice(tag.start, tag.end)) {
        source = source.slice(0, tag.start) + openTag + source.slice(tag.end);
        changed = true;
      }
    }
    if (changed) updated[relPath] = source;
  }
  return { updated: Object.keys(updated).length ? updated : null, rejected };
}