// WebNeo · HTML sanitizer for plugin-provided markup (ctx.ui.showPanel content).
// Whitelist-only: unknown tags are unwrapped or dropped, event handler attributes and
// javascript:/data:text/html URLs are stripped, inline styles are limited to a safe subset.

const ALLOWED_TAGS = new Set([
  'div', 'span', 'p', 'br', 'hr', 'section', 'header', 'footer', 'article', 'main', 'nav', 'aside',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'a', 'button', 'code', 'pre', 'strong', 'em', 'b', 'i', 'u', 'small', 'label', 'kbd', 'blockquote',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
  'img', 'figure', 'figcaption',
]);

// Tags dropped together with their content.
const DROP_TAGS = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'link', 'meta', 'base',
  'form', 'input', 'textarea', 'select', 'option', 'svg', 'math', 'template', 'noscript', 'video', 'audio', 'source', 'track', 'canvas', 'portal', 'dialog',
]);

const ALLOWED_ATTRS = new Set([
  'class', 'id', 'title', 'style', 'alt', 'width', 'height', 'colspan', 'rowspan', 'href', 'type', 'role', 'aria-label', 'aria-hidden',
]);

const SAFE_URL = /^(https?:|mailto:|tel:|#|\/|\.\/|\.\.\/)/i;
const SAFE_STYLE_PROP = /^(color|background(-[a-z-]+)?|font(-[a-z-]+)?|line-height|letter-spacing|border(-[a-z-]+)?|border-radius|padding(-[a-z-]+)?|margin(-[a-z-]+)?|width|max-width|min-width|height|max-height|min-height|display|gap|row-gap|column-gap|flex(-[a-z-]+)?|align-[a-z-]+|justify-[a-z-]+|text-[a-z-]+|white-space|overflow(-[a-z-]+)?|opacity|box-shadow|transition|transform|top|left|right|bottom)$/i;

function cleanStyle(style) {
  const out = [];
  for (const part of String(style || '').split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const prop = part.slice(0, i).trim();
    const val = part.slice(i + 1).trim();
    if (!SAFE_STYLE_PROP.test(prop)) continue;
    if (/url\s*\(|expression\s*\(|javascript:|@import|var\s*\(|behavior\s*:|-moz-binding/i.test(val)) continue;
    if (/[<>]/.test(val)) continue;
    out.push(`${prop}: ${val}`);
  }
  return out.join('; ');
}

function cleanNode(node, doc) {
  // Walk a snapshot of childNodes because we mutate while iterating.
  for (const child of [...node.childNodes]) {
    if (child.nodeType === 3) continue; // text
    if (child.nodeType !== 1) { child.remove(); continue; }
    const tag = child.tagName.toLowerCase();
    if (DROP_TAGS.has(tag)) { child.remove(); continue; }
    if (!ALLOWED_TAGS.has(tag)) {
      // Unknown but harmless wrapper: keep its (sanitized) children.
      cleanNode(child, doc);
      const frag = doc.createDocumentFragment();
      while (child.firstChild) frag.appendChild(child.firstChild);
      child.replaceWith(frag);
      continue;
    }
    for (const attr of [...child.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('data-')) continue; // data-* used by plugins (data-i, data-color …)
      if (!ALLOWED_ATTRS.has(name)) { child.removeAttribute(attr.name); continue; }
      if (name === 'style') {
        const cleaned = cleanStyle(attr.value);
        if (cleaned) child.setAttribute('style', cleaned); else child.removeAttribute('style');
      } else if (name === 'href') {
        if (!SAFE_URL.test(attr.value.trim())) { child.removeAttribute(attr.name); continue; }
        child.setAttribute('rel', 'noopener noreferrer');
      } else if (name === 'type' && tag === 'button') {
        if (!/^(button|submit|reset)$/i.test(attr.value.trim())) child.removeAttribute(attr.name);
      }
    }
    if (tag === 'img') {
      const src = (child.getAttribute('src') || '').trim();
      if (src && !/^(https?:|data:image\/(png|apng|jpe?g|jfif|gif|webp|bmp|avif);base64,|blob:|\.?\/)/i.test(src)) child.removeAttribute('src');
    }
    cleanNode(child, doc);
  }
}

/** Return a sanitized copy of an HTML string that is safe to assign to innerHTML. */
export function sanitizeHtml(html) {
  const src = String(html ?? '');
  if (!src) return '';
  try {
    const doc = new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${src}</body></html>`, 'text/html');
    cleanNode(doc.body, doc);
    return doc.body.innerHTML;
  } catch {
    return src.replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;'));
  }
}

/** Strip anything unsafe from a text snippet (used for labels / subtitles shown in the host UI). */
export function sanitizeText(text, max = 200) {
  return String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, max);
}

/** Normalize an untrusted file path from a ZIP archive / import; returns '' when unsafe. */
export function sanitizeZipPath(raw) {
  let name = String(raw ?? '').replace(/\\/g, '/');
  if (!name || /[\u0000-\u001f]/.test(name)) return '';
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return '';
  const segs = [];
  for (const seg of name.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return '';              // path traversal → reject the whole entry
    if (seg.length > 120) return '';
    segs.push(seg);
  }
  const out = segs.join('/');
  if (!out || out.length > 240) return '';
  return out;
}