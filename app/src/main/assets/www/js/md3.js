// WebNeo · Material Design 3 dynamic color theming
// Uses locally bundled @material/material-color-utilities + @material/web
import { themeFromSourceColor, argbFromHex, hexFromArgb } from '../vendor/md3/md3.bundle.js';

const SCHEME_KEYS = [
  'primary', 'onPrimary', 'primaryContainer', 'onPrimaryContainer',
  'secondary', 'onSecondary', 'secondaryContainer', 'onSecondaryContainer',
  'tertiary', 'onTertiary', 'tertiaryContainer', 'onTertiaryContainer',
  'error', 'onError', 'errorContainer', 'onErrorContainer',
  'background', 'onBackground', 'surface', 'onSurface', 'surfaceVariant', 'onSurfaceVariant',
  'outline', 'outlineVariant', 'shadow', 'scrim', 'inverseSurface', 'inverseOnSurface', 'inversePrimary',
];

const toKebab = (s) => s.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());

export function prefersDark() {
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function isDarkMode(mode) {
  return mode === 'dark' || (mode === 'system' && prefersDark());
}

/* ---------------------------- color math helpers ---------------------------- */
function hexToRgb(hex) {
  let h = String(hex).replace('#', '').trim();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function rgbToHex(r, g, b) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}
/** Linear blend: t=0 → a, t=1 → b */
function mixHex(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return rgbToHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
}
function hexToHsl(hex) {
  const [r0, g0, b0] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r0, g0, b0), min = Math.min(r0, g0, b0);
  let h = 0, s = 0; const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r0) h = (g0 - b0) / d + (g0 < b0 ? 6 : 0);
    else if (max === g0) h = (b0 - r0) / d + 2;
    else h = (r0 - g0) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}
function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let [r, g, b] = [0, 0, 0];
  if (hp < 1) [r, g, b] = [c, x, 0]; else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x]; else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c]; else [r, g, b] = [c, 0, x];
  const m = l - c / 2;
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

/**
 * Compute the full MD3 color token map for a seed color.
 * On top of the official Material color utilities scheme, WebNeo:
 *  1. tints the neutral surface / text / outline family with the seed's primary container
 *     so the whole UI carries a coherent cool, blue-leaning tone (dark: deep navy);
 *  2. rotates the tertiary palette to an analogous hue of the primary so brand gradients
 *     stay inside the same color family instead of drifting to pink/purple.
 */
export function computeScheme(seedHex, dark) {
  const theme = themeFromSourceColor(argbFromHex(seedHex));
  const scheme = (dark ? theme.schemes.dark : theme.schemes.light).toJSON();
  const neutral = theme.palettes.neutral;
  const neutralVariant = theme.palettes.neutralVariant;
  const t = (p, tone) => hexFromArgb(p.tone(tone));
  const out = {};
  for (const k of SCHEME_KEYS) out[toKebab(k)] = hexFromArgb(scheme[k]);

  const tint = out['primary-container'];
  const kSurf = dark ? 0.26 : 0.16;
  const surf = (tone) => mixHex(t(neutral, tone), tint, kSurf);

  // surfaces: blue-tinted neutral palette
  out['surface'] = surf(dark ? 6 : 98);
  out['background'] = out['surface'];
  out['surface-dim'] = surf(dark ? 6 : 87);
  out['surface-bright'] = dark ? mixHex(t(neutral, 24), tint, 0.3) : surf(98);
  out['surface-container-lowest'] = surf(dark ? 4 : 100);
  out['surface-container-low'] = surf(dark ? 10 : 96);
  out['surface-container'] = surf(dark ? 12 : 94);
  out['surface-container-high'] = surf(dark ? 17 : 92);
  out['surface-container-highest'] = surf(dark ? 22 : 90);
  out['surface-tint'] = out['primary'];

  // text / outline family keeps the same cast
  out['on-surface'] = dark ? mixHex(t(neutral, 92), out['primary'], 0.22) : mixHex(t(neutral, 12), out['primary'], 0.16);
  out['on-background'] = out['on-surface'];
  out['surface-variant'] = dark ? mixHex(t(neutralVariant, 30), tint, 0.35) : mixHex(t(neutralVariant, 90), tint, 0.5);
  out['on-surface-variant'] = dark ? mixHex(t(neutralVariant, 80), out['primary'], 0.18) : mixHex(t(neutralVariant, 30), out['primary'], 0.22);
  out['outline'] = dark ? mixHex(t(neutralVariant, 60), out['primary'], 0.15) : mixHex(t(neutralVariant, 50), out['primary'], 0.2);
  out['outline-variant'] = dark ? mixHex(t(neutralVariant, 30), tint, 0.45) : mixHex(t(neutralVariant, 80), tint, 0.55);

  // secondary family leans toward the primary tint
  out['secondary'] = mixHex(out['secondary'], out['primary'], dark ? 0.16 : 0.12);
  out['secondary-container'] = mixHex(out['secondary-container'], tint, dark ? 0.35 : 0.3);
  out['on-secondary'] = mixHex(out['on-secondary'], out['primary'], dark ? 0.1 : 0.1);
  out['on-secondary-container'] = mixHex(out['on-secondary-container'], out['primary-container'], dark ? 0.25 : 0.15);

  // inverse surfaces stay softly blue as well
  out['inverse-surface'] = mixHex(out['inverse-surface'], out['primary'], dark ? 0.12 : 0.1);
  out['inverse-primary'] = mixHex(out['inverse-primary'], out['primary'], 0.2);

  // tertiary: analogous hue of primary (keeps gradients in the same color family)
  const primaryHue = hexToHsl(out['primary'])[0];
  const targetHue = primaryHue - 16;
  for (const key of ['tertiary', 'on-tertiary', 'tertiary-container', 'on-tertiary-container']) {
    const hsl = hexToHsl(out[key]);
    // keep near-white / near-black tokens neutral, give the chromatic ones a vivid sky-blue saturation
    const sat = (hsl[2] > 0.12 && hsl[2] < 0.9) ? Math.max(hsl[1], 0.62) : hsl[1];
    out[key] = hslToHex(targetHue, sat, hsl[2]);
  }
  return out;
}

/** Apply MD3 color tokens + custom WebNeo variables to :root. */
export function applyTheme(seedHex, mode) {
  const dark = isDarkMode(mode);
  const scheme = computeScheme(seedHex, dark);
  const root = document.documentElement;
  for (const [k, v] of Object.entries(scheme)) root.style.setProperty(`--md-sys-color-${k}`, v);
  // Convenience aliases used by custom styles
  const s = (k) => `var(--md-sys-color-${k})`;
  root.style.setProperty('--neo-surface', s('surface'));
  root.style.setProperty('--neo-primary', s('primary'));
  root.style.setProperty('--neo-on-primary', s('on-primary'));
  root.style.setProperty('--neo-outline', s('outline-variant'));
  root.style.setProperty('--neo-seed', seedHex);
  root.style.setProperty('--neo-elev-1', dark ? '0 1px 2px rgba(0,0,0,.45), 0 2px 6px rgba(0,0,0,.25)' : '0 1px 2px rgba(0,0,0,.10), 0 2px 6px rgba(0,0,0,.06)');
  root.style.setProperty('--neo-elev-2', dark ? '0 2px 6px rgba(0,0,0,.5), 0 8px 24px rgba(0,0,0,.35)' : '0 2px 6px rgba(0,0,0,.10), 0 10px 28px rgba(0,0,0,.10)');
  root.style.setProperty('--neo-elev-3', dark ? '0 6px 18px rgba(0,0,0,.55), 0 16px 48px rgba(0,0,0,.45)' : '0 6px 18px rgba(0,0,0,.12), 0 18px 48px rgba(0,0,0,.16)');
  root.dataset.theme = dark ? 'dark' : 'light';
  root.style.colorScheme = dark ? 'dark' : 'light';
  // Update browser chrome color
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', scheme['surface-container']);
  return { dark, scheme };
}

export { themeFromSourceColor, argbFromHex, hexFromArgb };