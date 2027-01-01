// WebNeo · application bootstrap & orchestration
import { icon, ICON_PATHS } from './icons.js';
import { Host } from './host.js';
import { openTerminalSheet, closeTerminalSheet } from './terminal.js';
import { applyTheme, isDarkMode, prefersDark } from './md3.js';
import {
  loadSettings, saveSettings, db, listProjects, saveProject, createProject, normalizeProject, clampPort, pickEntry,
  exportAllData, uid, debounce, DEFAULT_SEED, unlockSettingsSecrets, secretsSettled, clearProfileSecret,
  getActiveAiProfile, normalizeAiModels, clearNativeKeyBackups,
} from './store.js';
import { projectHasPhp, phpFiles, phpEntryFor, previewEntryFor } from './php.js';
import { patchPhpVisualFiles } from './php-visual.js';
import { TEMPLATES, TEMPLATE_CATEGORIES, getTemplate, templateGroups, instantiateTemplateFiles } from './templates.js';
import {
  esc, toast, openSheet, actionSheet, confirmDialog, promptDialog, relTime, formatBytes,
  fileLang, fileKind, fileIconName, copyText, download, closeSheets,
} from './ui.js';
import {
  EditorHost, BUILTIN_THEMES, EDITOR_FONTS, resolveEditorFontId, resolveMinimap, editorPreviewPalette,
  registerCustomEditorFonts, loadCustomEditorFonts, importCustomEditorFont, removeCustomEditorFont, CUSTOM_FONT_EXTENSIONS,
} from './editor.js';
import { PreviewHost, buildPreviewHtml, buildStandaloneHtml, DEVICES, DEVICE_PROFILES, fitDevice, emptyPreviewHtml, phpPreviewTarget } from './preview.js';
import { VisualEditor } from './visual.js';
import { PluginHost, renderPluginsUI, openPluginDocs, closePluginDocs, openPluginSource, BUILTIN_PLUGINS } from './plugins.js';
import { AIAssistant, chatCompletion } from './ai.js';
import { buildWebAppZip, downloadWebApp, exportProjectJson, parseImportedFile } from './build.js';
import { buildProjectApk, downloadApk } from './apk.js';
import {
  MANIFEST_NAME, WEBAPP_SOURCE_DIR, createWebappManifest, readWebappManifest, writeWebappManifest,
  scaffoldWebappFiles, flattenWebappProject, webappEntryPath, isValidPackageName, formatDate,
} from './manifest.js';
import { unzipBytes, entriesToFiles, stripCommonRootPair } from './zip-import.js';
import { attachLsp, ensureLspFor, ensureLspForProject, problemsFor as lspProblems, lspActiveModes, lspInterface, refreshModelDiagnostics } from './lsp.js';

const $ = (id) => document.getElementById(id);

const state = {
  settings: loadSettings(),
  projects: [],
  project: null,
  activeFile: null,
  openTabs: [],          // VS Code-style open editor tabs (does NOT delete files when closed)
  dirtyFiles: new Set(), // files with unsaved changes since last project save
  view: 'projects',
  device: 'phone',
  dirty: false,
  saving: false,
  projectQuery: '',
  projectSort: 'recent',
  projectSortReverse: false,
  collapsedDirs: new Set(),
  rootCollapsed: false,
  portPreview: null,     // { projectId, url, forwardId, port, localPort } — 端口预览（原生端口转发）
  _suppressEditorChange: false,
  _suppressDepth: 0,
};

let editor = null;
let editorReady = false;
let visual = null;
let pluginHost = null;
let ai = null;
let previewHost = null;
let splitHost = null;
let consoleLogs = [];

/* ==========================================================================
   Theme
   ========================================================================== */

function applyThemeNow() {
  const res = applyTheme(state.settings.seedColor, state.settings.themeMode);
  editor?.setTheme(res.dark, { themeId: state.settings.editorTheme, customThemes: state.settings.editorThemes });
  applyEditorHighlightTheme();
  if (Host.native) Host.system.setTheme(!!res.dark).catch(() => { /* theme is cosmetic */ });
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', res.scheme['surface-container']);
  try { if (typeof refreshHighlightPreview === 'function') refreshHighlightPreview(); } catch { /* settings page not open */ }
}

/** 重新应用编辑器语法高亮主题（可能是 WebNeo 明暗、Monaco 内置或导入的自定义主题）。 */
function applyEditorHighlightTheme() {
  if (!editorReady || !editor) return;
  editor.setTheme(isDarkMode(state.settings.themeMode), {
    themeId: state.settings.editorTheme || 'auto',
    customThemes: state.settings.editorThemes || [],
  });
}
const COMPACT_QUERY = '(max-width: 899px), (pointer: coarse) and (max-width: 1366px)';
/** 手机端布局（含平板）：真正的桌面端才走双栏/顶栏那套 */
function isCompactLayout() {
  try { return window.matchMedia(COMPACT_QUERY).matches; } catch { return window.innerWidth <= 899; }
}
const DESKTOP_QUERY = '(min-width: 900px) and (pointer: fine)';
/** 真正的桌面端：VS Code 风格外壳（活动栏 + 资源管理器 + 状态栏） */
function isDesktopShell() {
  try { return window.matchMedia(DESKTOP_QUERY).matches; } catch { return window.innerWidth >= 900; }
}

if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (state.settings.themeMode === 'system') applyThemeNow();
  });
}

/* ==========================================================================
   Saving helpers
   ========================================================================== */

const AUTO_SAVE_INTERVALS = [30, 60, 180, 300]; // seconds: 30s / 1m / 3m / 5m
let autoSaveTimer = null;
let saveInFlight = null;
let editVersion = 0;

function autoSaveSeconds() {
  const v = Number(state.settings.autoSaveInterval);
  return AUTO_SAVE_INTERVALS.includes(v) ? v : 60;
}

function cancelAutoSave() {
  if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
}

function scheduleAutoSave() {
  if (!state.project || !state.settings.autoSave) return;
  if (autoSaveTimer) return;
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    if (state.project && state.dirty) persistProject.flush();
  }, autoSaveSeconds() * 1000);
}

async function saveProjectNow() {
  const project = state.project;
  if (!project) return;
  if (saveInFlight) {
    await saveInFlight.catch(() => {});
    if (state.project !== project || !state.dirty) return;
  }
  const version = editVersion;
  state.saving = true;
  updateSavedStatus();
  const task = (async () => {
    try {
      await saveProject(project);
      // keep in-memory list in sync
      const idx = state.projects.findIndex((p) => p.id === project.id);
      if (idx >= 0) state.projects[idx] = project; else state.projects.unshift(project);
      if (state.project === project) {
        state.saving = false;
        if (version === editVersion) {
          state.dirty = false;
          state.dirtyFiles.clear();
          updateTabDirtyUI();
        }
        updateSavedStatus();
        if (state.dirty && state.settings.autoSave) scheduleAutoSave();
      }
      if (drawerOpen() || isDesktopShell()) renderMobileTree();
      pluginHost?.dispatchHooks('save', { project });
    } catch (e) {
      state.saving = false;
      updateSavedStatus();
      toast('保存失败：' + (e.message || e), { type: 'error' });
    } finally {
      if (saveInFlight === task) saveInFlight = null;
    }
  })();
  saveInFlight = task;
  await task;
}

// Auto-save entry point: schedules a save using the configured interval when auto-save is on.
// `.flush()` saves immediately (manual save / project switch / page hide) regardless of the switch.
const persistProject = Object.assign(
  () => scheduleAutoSave(),
  {
    cancel: cancelAutoSave,
    flush() {
      cancelAutoSave();
      if (!state.project || !state.dirty) return Promise.resolve();
      return saveProjectNow();
    },
  },
);

function markDirty() {
  state.dirty = true;
  editVersion++;
  updateSavedStatus();
  if (drawerOpen() || isDesktopShell()) renderMobileTree();
  if (state.settings.autoSave) scheduleAutoSave();
}

function updateSavedStatus() {
  const el = $('stSaved');
  if (!el) return;
  if (!state.settings.autoSave) { el.textContent = state.dirty ? '未保存 · Ctrl+S' : '已保存'; el.className = state.dirty ? 'dirty' : ''; return; }
  if (state.saving) { el.textContent = '保存中…'; el.className = 'saving'; }
  else if (state.dirty) { el.textContent = '未保存'; el.className = 'dirty'; }
  else { el.textContent = '已保存'; el.className = ''; }
}

async function saveNow(showToast = false) {
  await persistProject.flush?.();
  if (showToast) toast('项目已保存', { type: 'success', duration: 1400 });
}

/* ==========================================================================
   View routing
   ========================================================================== */

const OVERLAY_CLOSE_MS = 210;
/** Show a standalone page (cancels any in-flight close animation). */
function openOverlayPage(page) {
  if (!page) return;
  clearTimeout(page._closeTimer);
  page.classList.remove('closing');
  page.classList.add('open');
  page.setAttribute('aria-hidden', 'false');
}
/** Hide a standalone page with a short exit animation. */
function closeOverlayPage(page) {
  if (!page || !page.classList.contains('open')) return;
  page.classList.remove('open');
  page.classList.add('closing');
  page.setAttribute('aria-hidden', 'true');
  clearTimeout(page._closeTimer);
  page._closeTimer = setTimeout(() => {
    page.classList.remove('closing');
    page._closeTimer = 0;
  }, OVERLAY_CLOSE_MS);
}

function navigate(view) {
  const allowed = ['projects', 'code', 'preview', 'visual', 'plugins'];
  if (!allowed.includes(view)) view = 'projects';
  if (view !== 'projects' && view !== 'plugins' && !state.project) {
    toast('请先新建或打开一个项目');
    view = 'projects';
  }
  const prevView = document.querySelector('.view.active');
  const alreadyOnView = !!prevView && prevView.dataset.view === view && state.view === view;
  if (!alreadyOnView) {
    document.querySelectorAll('.view.leaving').forEach((v) => {
      if (v !== prevView) { clearTimeout(v._leaveTimer); v.classList.remove('leaving'); }
    });
  }
  state.view = view;
  $('app').dataset.view = view;
  if (!alreadyOnView) {
    document.querySelectorAll('.view').forEach((v) => {
      const on = v.dataset.view === view;
      if (on) {
        clearTimeout(v._leaveTimer);
        v.classList.remove('leaving');
        v.classList.add('active');
      } else {
        v.classList.remove('active');
        if (v === prevView) {
          v.classList.add('leaving');
          clearTimeout(v._leaveTimer);
          v._leaveTimer = setTimeout(() => { v.classList.remove('leaving'); v._leaveTimer = 0; }, 260);
        } else {
          v.classList.remove('leaving');
        }
      }
    });
  }
  const nav = $('bottomNav');
  const tabs = [...nav.querySelectorAll('md-navigation-tab')];
  const idx = tabs.findIndex((t) => t.dataset.view === view);
  if (idx >= 0) {
    tabs.forEach((t, i) => { t.active = i === idx; });
    try { nav.activeIndex = idx; } catch { /* */ }
  }
  if (view === 'projects') renderProjects();
  if (view === 'code') { ensureEditor(); applySplit(); if (isSplitActive()) refreshSplitPreview(); editor?.layout(); renderCodeToolbar(); syncSvgUi({ refresh: true }); if (isDesktopShell()) renderMobileTree(); }
  if (view !== 'visual' && rulerState.open) closeVisualRuler();
  if (view === 'preview') refreshPreview();
  if (view === 'visual') { requestAnimationFrame(() => { visual?.init(); visual?.render(); }); }
  if (view === 'plugins') renderPlugins();
  if (view !== 'code') $('codeBody')?.classList.remove('split');
  if (view !== 'code') closeMobileDrawer();
  renderMobileBar();
  syncDesktopShell();
  if (view === 'code') requestAnimationFrame(() => { editor?.layout(); });
}

/* ==========================================================================
   Project management
   ========================================================================== */

async function loadProjects() {
  state.projects = (await listProjects()).map(normalizeProject).filter(Boolean);
  // No projects means an empty home list with the "新建项目" entry — never auto-create one.
  const savedId = state.settings.activeProjectId;
  // null means the user explicitly exited the project — stay on the home list.
  const initial = savedId === null ? null : (state.projects.find((p) => p.id === savedId) || state.projects[0]);
  state.project = initial || null;
  if (state.project) {
    applyProjectTabs(state.project);
    state.settings.activeProjectId = state.project.id;
    saveSettings(state.settings);
    ai?.setScope(state.project.id);
  } else {
    ai?.setScope(null);
  }
  if (!state.project && state.settings.activeProjectId !== null) {
    state.settings.activeProjectId = null;
    saveSettings(state.settings);
  }
  updateTopProject();
  renderProjects();
}

function updateTopProject() {
  const el = $('topProjectName');
  if (el) el.textContent = state.project ? state.project.name : '未打开项目';
}

async function openProject(id, { go = true } = {}) {
  const p = state.projects.find((x) => x.id === id);
  if (!p) return;
  if (state.project && state.project.id !== id && state.dirty) persistProject.flush?.();
  if (state.portPreview && state.portPreview.projectId !== id) stopPortPreview({ silent: true });
  state.project = p;
  svgPreviewOpen = false;
  revokeSvgPreviewUrl();
  syncSvgUi();
  applyProjectTabs(p);
  state.settings.activeProjectId = p.id;
  saveSettings(state.settings);
  updateTopProject();
  ai?.setScope(p.id);
  // reset editor models for the new project
  if (editor) { editor.reset(); editorReady && syncEditorFile(); }
  renderProjects();
  renderFileTabs();
  renderCodeToolbar();
  state.visualRenderedFor = null;
  pluginHost?.dispatchHooks('projectOpen', { project: p });
  pluginHost?.pushState();
  if (editorReady) {
    ensureLspForProject(p);
    warmLspModels(p);
    setTimeout(() => { paintProblemsChip(); }, 1200);
  }
  if (go) navigate('code');
}

function setActiveFile(path, { focus = false } = {}) {
  if (!state.project || state.project.files[path] === undefined) return;
  const prevFile = state.activeFile;
  if (prevFile !== path) svgPreviewOpen = false;
  if (!state.openTabs.includes(path)) state.openTabs.push(path);
  state.activeFile = path;
  syncEditorFile({ focus });
  renderFileTabs();
  updateLangStatus();
  syncSvgUi({ refresh: prevFile !== path });
  ensureLspFor(path).then((ok) => { if (ok) { refreshModelDiagnostics(path); setTimeout(refreshProblemsChip, 800); } });
  persistTabs();
  if (isDesktopShell()) renderMobileTree();
  pluginHost?.pushState();
}

function syncEditorFile({ focus = false } = {}) {
  if (!editor || !state.project || !state.activeFile) return;
  const content = state.project.files[state.activeFile];
  if (content === undefined) return;
  state._suppressEditorChange = true;
  try { editor.openFile(state.activeFile, content, { focus }); } catch (e) { console.warn(e); }
  state._suppressEditorChange = false;
  updateLangStatus();
}

function updateLangStatus() {
  const el = $('stLang');
  if (el) el.textContent = state.activeFile ? fileLang(state.activeFile).toUpperCase() : '—';
}

/** 给项目里所有 HTML/CSS/JS/JSON 文件都建好 Monaco 模型，后台诊断才能覆盖整个工程。 */
function warmLspModels(project = state.project) {
  if (!editorReady || !editor || !project) return;
  for (const [path, content] of Object.entries(project.files || {})) {
    if (typeof content !== 'string') continue;
    if (content.length > 400 * 1024) continue;
    if (!['html', 'css', 'javascript', 'typescript', 'json', 'php'].includes(fileLang(path))) continue;
    try { editor.ensureModel(path, content); } catch { /* */ }
  }
}

/** 新文件 / 非活动文件：保证有 Monaco 模型，语言服务的后台诊断才覆盖得到 */
function ensureLspModel(path, content) {
  if (!editorReady || !editor || !state.project) return;
  if (!['html', 'css', 'javascript', 'typescript', 'json', 'php'].includes(fileLang(path))) return;
  try {
    if (!editor.getModel(path)) editor.ensureModel(path, content ?? state.project.files[path] ?? '');
    refreshModelDiagnostics(path);
  } catch { /* */ }
}

/** Update or create a file from code / visual / AI / plugins. Keeps editor and preview in sync. */
function updateFile(path, content, opts = {}) {
  if (!state.project) return false;
  state.project.files[path] = content;
  const isActive = state.activeFile === path;
  if (editor) {
    state._suppressEditorChange = true;
    try { editor.updateContent(path, content); } catch { /* */ }
    state._suppressEditorChange = false;
  }
  ensureLspModel(path, content);
  markDirty();
  schedulePreviewSync();
  if (isActive && /\.svg$/i.test(path) && svgPreviewOpen) scheduleSvgPreviewRefresh();
  if (opts.source === 'visual') pluginHost?.dispatchHooks('visualCommit', { project: state.project, path });
  pluginHost?.pushState();
  return true;
}

function createFile(path, content = '', opts = {}) {
  if (!state.project) return false;
  path = String(path || '').trim().replace(/^\/+/, '').replace(/^\.\//, '');
  const err = validateNewPath(path, state.project.files);
  if (err) { if (!opts.silent) toast(err, { type: 'error' }); return false; }
  state.project.files[path] = content;
  ensureLspModel(path, content);
  if (!opts.silent) {
    setActiveFile(path);
    markDirty();
    schedulePreviewSync();
    toast(`已创建 ${path}`, { type: 'success' });
    if (state.view !== 'code') navigate('code');
  } else {
    markDirty();
    schedulePreviewSync();
  }
  pluginHost?.pushState();
  return true;
}

function deleteFile(path, opts = {}) {
  if (!state.project) return false;
  const files = state.project.files;
  if (files[path] === undefined) return false;
  const htmls = Object.keys(files).filter((f) => /\.html?$/i.test(f));
  if (/\.html?$/i.test(path) && htmls.length <= 1) {
    if (!opts.silent) toast('项目至少需要保留一个 HTML 文件', { type: 'error' });
    return false;
  }
  delete files[path];
  editor?.removeModel(path);
  state.dirtyFiles.delete(path);
  const tabIdx = state.openTabs.indexOf(path);
  if (tabIdx >= 0) state.openTabs.splice(tabIdx, 1);
  if (state.activeFile === path) {
    const neighbor = state.openTabs[Math.min(tabIdx, state.openTabs.length - 1)] || null;
    state.activeFile = neighbor && files[neighbor] !== undefined
      ? neighbor
      : (state.project.entry && files[state.project.entry] !== undefined ? state.project.entry : Object.keys(files)[0]);
    if (state.activeFile && !state.openTabs.includes(state.activeFile)) state.openTabs.push(state.activeFile);
    syncEditorFile();
  }
  if (state.project.entry === path) {
    state.project.entry = pickEntry(files, '');
  }
  renderFileTabs();
  markDirty();
  schedulePreviewSync();
  if (!opts.silent) toast(`已删除 ${path}`);
  pluginHost?.pushState();
  return true;
}

function validateNewPath(p, existing, { allowExisting = false } = {}) {
  if (!p) return '请输入文件名';
  if (p.includes('..') || p.includes('\\') || p.startsWith('/') || p.length > 120) return '路径不合法';
  if (!/^[\w\u4e00-\u9fa5][\w\u4e00-\u9fa5./ -]*$/.test(p)) return '文件名只能包含字母、数字、中文与 - _ . /';
  if (/[./ ]$/.test(p)) return '文件名不能以 . / 空格 结尾';
  if (!allowExisting && existing[p] !== undefined) return '同名文件已存在';
  return '';
}

/** Rename (or move) a project file, keeping editor models, open tabs and entry in sync. */
function renameFile(oldPath, newPath, opts = {}) {
  if (!state.project) return false;
  const files = state.project.files;
  if (files[oldPath] === undefined) return false;
  newPath = String(newPath || '').trim().replace(/^\/+/, '').replace(/^\.\//, '');
  if (!newPath || newPath === oldPath) return true;
  const err = validateNewPath(newPath, files);
  if (err) { if (!opts.silent) toast(err, { type: 'error' }); return false; }
  if (files[newPath] !== undefined) { if (!opts.silent) toast('同名文件已存在', { type: 'error' }); return false; }
  const content = files[oldPath];
  delete files[oldPath];
  files[newPath] = content;
  if (state.project.entry === oldPath) state.project.entry = newPath;
  editor?.renameModel(oldPath, newPath, content);
  state.openTabs = state.openTabs.map((p) => (p === oldPath ? newPath : p));
  if (state.dirtyFiles.delete(oldPath)) state.dirtyFiles.add(newPath);
  if (state.activeFile === oldPath) {
    state.activeFile = newPath;
    if (!state.openTabs.includes(newPath)) state.openTabs.push(newPath);
    syncEditorFile();
  }
  renderFileTabs();
  markDirty();
  schedulePreviewSync();
  if (!opts.silent) toast(`已重命名为 ${newPath}`, { type: 'success' });
  return true;
}

/* ==========================================================================
   Create project (v1.4): 工程类型 · 工程模板 · 工程名称 · 软件名称 · 软件包名
   ========================================================================== */

const CREATE_TYPES = {
  web: {
    label: '纯Web项目', icon: 'language',
    hint: '纯Web项目：源码放在工程根目录，入口 index.html，可实时预览、导出静态站点或 PWA。',
    defaultName: '我的网页',
  },
  webapp: {
    label: 'WebApp项目', icon: 'android',
    hint: 'WebApp项目：前端源码放在 native/ 子目录，根目录生成 WebappManifest.json，可直接编译为 Android APK。',
    defaultName: '我的应用',
  },
};

const createState = { type: 'web', template: 'blank', iconFile: null, iconUrl: '', iconName: '' };
const DEFAULT_CREATE_ICON_URL = new URL('../icons/icon-192.png', import.meta.url).href;

function resetCreateIcon() {
  if (createState.iconUrl) {
    try { URL.revokeObjectURL(createState.iconUrl); } catch { /* ignore */ }
  }
  createState.iconFile = null;
  createState.iconUrl = '';
  createState.iconName = '';
  const prev = $('cpIconPrev');
  if (prev) prev.src = DEFAULT_CREATE_ICON_URL;
  const nameEl = $('cpIconName');
  if (nameEl) nameEl.textContent = 'WebNeo 默认图标';
  const resetBtn = $('cpIconReset');
  if (resetBtn) resetBtn.hidden = true;
  const fileInput = $('cpIconFile');
  if (fileInput) fileInput.value = '';
}

async function buildCreateWebappIcon(file) {
  let blob = file;
  let ext = 'png';
  if (file) {
    ext = (file.name.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (ext === 'svg+xml') ext = 'svg';
    if (ext === 'jpeg') ext = 'jpg';
    if (!['png', 'jpg', 'webp', 'gif', 'svg'].includes(ext)) {
      const typeExt = String(file.type || '').split('/')[1] || '';
      ext = typeExt === 'jpeg' ? 'jpg' : (['png', 'jpg', 'webp', 'gif', 'svg'].includes(typeExt) ? typeExt : 'png');
    }
  } else {
    // 未选择图标时把内置 WebNeo 图标写入工程的 icons/ 文件夹。
    try {
      const res = await fetch(DEFAULT_CREATE_ICON_URL);
      if (!res.ok) throw new Error('default icon fetch failed');
      blob = await res.blob();
    } catch {
      return null;
    }
  }
  if (!blob) return null;
  const mime = blob.type || ({ png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' }[ext]) || 'application/octet-stream';
  const b64 = await blobToBase64(blob);
  const path = `icons/icon.${ext}`;
  return { path, record: { mime, size: blob.size, b64 } };
}

function slugifyPackage(name) {
  const ascii = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
  const tail = ascii.split('.').filter(Boolean).slice(-2).join('') || 'app';
  const pkg = `com.example.${tail}`.replace(/\.+/g, '.');
  return isValidPackageName(pkg) ? pkg : 'com.example.app';
}

function createTypeUI() {
  const t = CREATE_TYPES[createState.type];
  $('cpTypeText').textContent = t.label;
  $('cpTypeIc').innerHTML = icon(t.icon);
  const cube = $('createCube');
  if (cube) {
    const isApp = createState.type === 'webapp';
    cube.classList.toggle('is-app', isApp);
    cube.classList.toggle('is-web', !isApp);
    cube.innerHTML = icon(isApp ? 'android' : 'language');
  }
  const isApp = createState.type === 'webapp';
  $('cpAppNameField').hidden = !isApp;
  $('cpIconField').hidden = !isApp;
  $('cpPkgField').hidden = !isApp;
  if (isApp && !createState.iconUrl && $('cpIconPrev')) $('cpIconPrev').src = DEFAULT_CREATE_ICON_URL;
  $('cpHint').textContent = t.hint;
  const nameInp = $('cpName');
  if (nameInp) nameInp.placeholder = `例如：${t.defaultName}`;
  $('cpTplText').textContent = getTemplate(createState.template).name;
  $('cpTypeMenu').querySelectorAll('[data-type]').forEach((b) => {
    const on = b.dataset.type === createState.type;
    b.classList.toggle('on', on);
  });
}

function openCreatePage() {
  const page = $('createPage');
  if (!page) return;
  createState.type = 'web';
  createState.template = 'blank';
  $('cpName').value = CREATE_TYPES.web.defaultName;
  $('cpName').dataset.touched = '';
  $('cpAppName').value = CREATE_TYPES.webapp.defaultName;
  $('cpAppName').dataset.touched = '';
  $('cpPkg').value = slugifyPackage(CREATE_TYPES.webapp.defaultName);
  $('cpPkg').dataset.touched = '';
  $('cpTypeMenu').hidden = true;
  resetCreateIcon();
  createTypeUI();
  openOverlayPage(page);
  setTimeout(() => {
    const inp = $('cpName');
    try { inp.focus({ preventScroll: true }); inp.select(); } catch { /* ignore */ }
  }, 200);
}

/** Backwards-compatible alias: every "新建项目" entry point lands on the create page. */
function openTemplateSheet() { openCreatePage(); }

function closeCreatePage() {
  const page = $('createPage');
  if (!page) return;
  closeOverlayPage(page);
  $('cpTypeMenu').hidden = true;
}

function openCreateTypeMenu() {
  const menu = $('cpTypeMenu');
  const btn = $('cpTypeBtn');
  if (!menu || !btn) return;
  menu.hidden = false;
  const r = btn.getBoundingClientRect();
  const width = Math.min(Math.max(r.width, 248), window.innerWidth - 32);
  menu.style.width = width + 'px';
  menu.style.left = Math.min(r.left, window.innerWidth - width - 12) + 'px';
  menu.style.top = (r.bottom + 6) + 'px';
}

function openCreateTemplateChooser() {
  const groups = templateGroups();
  const content = `<div class="tpl-groups">${groups.map((g) => `
    <section class="tpl-group" data-cat="${esc(g.id)}">
      <div class="tpl-group-head">
        <span class="tpl-group-ic">${icon(g.icon)}</span>
        <span class="tpl-group-text"><strong class="tpl-group-title">${esc(g.name)}</strong><small class="tpl-group-desc">${esc(g.desc)}</small></span>
        <span class="tpl-group-count">${g.templates.length} 个</span>
      </div>
      <div class="tpl-list">${g.templates.map((t) => `
        <button class="tpl-card ${t.id === createState.template ? 'on' : ''}" data-tpl="${t.id}">
          <span class="tpl-ic${t.icon === 'php' ? ' is-php' : ''}" style="background:${t.icon === 'php' ? 'linear-gradient(135deg,#5b4bb7,#9a7bff)' : t.accent}">${icon(t.icon)}</span>
          <span class="tpl-info"><span class="tpl-name">${esc(t.name)}</span><span class="tpl-desc">${esc(t.desc)}</span></span>
          <span class="tpl-arrow">${icon(t.id === createState.template ? 'check' : 'chevron_right')}</span>
        </button>`).join('')}</div>
    </section>`).join('')}</div>`;
  const sh = openSheet({ title: '工程模板', subtitle: '选择一个起点，创建后可以随时改源码', content, className: 'sheet-templates' });
  sh.body.querySelectorAll('[data-tpl]').forEach((btn) => btn.addEventListener('click', () => {
    createState.template = btn.dataset.tpl;
    createTypeUI();
    sh.close();
  }));
}

async function submitCreatePage() {
  const btn = $('cpCreate');
  if (btn.dataset.busy) return;
  const type = createState.type;
  const name = $('cpName').value.trim();
  const appName = type === 'webapp' ? ($('cpAppName').value.trim() || name) : name;
  const pkg = $('cpPkg').value.trim();
  if (!name) { toast('请填写工程名称', { type: 'error' }); $('cpName').focus(); return; }
  if (name.length > 40) { toast('工程名称最多 40 个字符', { type: 'error' }); return; }
  if (type === 'webapp' && !isValidPackageName(pkg)) {
    toast('软件包名不合法，示例：com.example.app', { type: 'error' });
    $('cpPkg').focus();
    return;
  }
  btn.dataset.busy = '1';
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = '正在创建…';
  try {
    const tpl = getTemplate(createState.template);
    const tplEntry = tpl.entry || 'index.html';
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 18) || 'app';
    const tplFiles = instantiateTemplateFiles(tpl, `${slug}_${Date.now().toString(36)}`);
    let files;
    let entry = tplEntry;
    let binaries = {};
    let dirs = [];
    let iconPath = '';
    if (type === 'webapp') {
      files = scaffoldWebappFiles(tplFiles, WEBAPP_SOURCE_DIR);
      entry = `${WEBAPP_SOURCE_DIR}/${tplEntry}`;
      // WebApp 项目强制创建 icons 文件夹并写入默认或用户选择的图标。
      const iconBin = await buildCreateWebappIcon(createState.iconFile);
      if (iconBin) {
        binaries = { [iconBin.path]: iconBin.record };
        iconPath = iconBin.path;
      }
      dirs = ['icons'];
      files[MANIFEST_NAME] = JSON.stringify(createWebappManifest({
        appName, packageName: pkg, versionName: '1.0', versionCode: 1,
        webSourcePath: WEBAPP_SOURCE_DIR, entryFileName: tplEntry,
        iconPath,
      }), null, 2) + '\n';
    } else {
      files = { ...tplFiles };
    }
    const project = createProject({
      name, description: tpl.desc, files, entry,
      icon: type === 'webapp' ? 'android' : tpl.icon,
      appType: type, appName, packageName: type === 'webapp' ? pkg : '',
      versionName: '1.0', versionCode: 1,
      webSourcePath: type === 'webapp' ? WEBAPP_SOURCE_DIR : '',
      binaries, dirs, iconPath,
    });
    await saveProject(project);
    state.projects.unshift(project);
    closeCreatePage();
    await openProject(project.id, { go: true });
    toast(`已创建「${project.name}」`, { type: 'success', action: { label: '预览', onClick: () => navigate('preview') } });
  } catch (err) {
    console.error(err);
    toast('创建失败：' + (err.message || err), { type: 'error' });
  } finally {
    btn.disabled = false;
    btn.textContent = label;
    delete btn.dataset.busy;
  }
}

/* ---------------- home side drawer ---------------- */

function openHomeDrawer() {
  const layer = $('mHomeLayer');
  if (!layer) return;
  closeCreatePage();
  layer.classList.add('open');
  layer.setAttribute('aria-hidden', 'false');
}

function closeHomeDrawer() {
  const layer = $('mHomeLayer');
  if (!layer || !layer.classList.contains('open')) return;
  layer.classList.remove('open');
  layer.setAttribute('aria-hidden', 'true');
}

/* ---------------- import a project from a .zip archive ---------------- */

async function importZipProject(file) {
  if (!file) return;
  if (file.size > 24 * 1024 * 1024) { toast('压缩包过大（上限 24MB）', { type: 'error' }); return; }
  toast('正在解压…', { duration: 1200 });
  try {
    const entries = await unzipBytes(new Uint8Array(await file.arrayBuffer()));
    const { files: rawFiles, binaries: rawBinaries, skipped, rejected } = entriesToFiles(entries);
    if (rejected.length) console.warn('[WebNeo] 导入时忽略了不安全的条目：', rejected.slice(0, 10));
    const stripped = stripCommonRootPair(rawFiles, rawBinaries || {});
    const files = stripped.files;
    const binaries = stripped.binaries || {};
    if (!Object.keys(files).length) { toast('压缩包里没有可识别的文本文件', { type: 'error' }); return; }
    const manifest = readWebappManifest(files);
    const baseName = file.name.replace(/\.zip$/i, '') || '导入的项目';
    let entry = '';
    let appType = 'web';
    if (manifest) {
      appType = 'webapp';
      const candidate = webappEntryPath(manifest);
      entry = files[candidate] !== undefined ? candidate : '';
    }
    if (!entry) entry = pickEntry(files, '');
    const hasEntry = files[entry] !== undefined;
    if (!hasEntry) { toast('压缩包里没有 HTML / PHP 入口文件', { type: 'error' }); return; }
    const project = createProject({
      name: manifest?.appName || baseName,
      description: `从 ${file.name} 导入`,
      files, binaries, entry,
      icon: appType === 'webapp' ? 'android' : 'folder_special',
      appType,
      appName: manifest?.appName || baseName,
      packageName: manifest?.packageName || '',
      versionName: manifest?.versionName || '1.0',
      versionCode: manifest?.versionCode || 1,
      webSourcePath: appType === 'webapp' ? (manifest.webSourcePath || WEBAPP_SOURCE_DIR) : '',
    });
    await saveProject(project);
    state.projects.unshift(project);
    await openProject(project.id, { go: true });
    const binCount = Object.keys(binaries).length;
    const extra = (binCount ? `，含 ${binCount} 个图片/字体资源` : '') + (skipped.length ? `，已跳过 ${skipped.length} 个文件` : '') + (rejected.length ? `，已忽略 ${rejected.length} 个不安全条目` : '');
    toast(`已导入「${project.name}」${extra}`, { type: 'success' });
  } catch (err) {
    console.error(err);
    toast('导入失败：' + (err.message || err), { type: 'error' });
  }
}

function promptNewFileName(dirPrefix = '') {
  const base = String(dirPrefix || '').replace(/\/+$/, '');
  return promptDialog({
    title: base ? `在 ${base}/ 新建文件` : '新建文件',
    label: '文件路径',
    value: base ? `${base}/` : '',
    placeholder: '例如：about.html、app.vue、notes',
    hint: '任意扩展名都行（.html .css .js .vue .ts … 或没有扩展名），未知类型按纯文本编辑；可带子目录，如 pages/about.html',
    confirmText: '创建',
    validate: (v) => {
      const p = String(v || '').trim().replace(/^\/+/, '').replace(/^\/\//, '');
      if (!p) return '请输入文件名';
      return validateNewPath(p, treeFilesOf(state.project));
    },
  });
}

/** Prompt + create a new (possibly empty) folder. */
function promptNewFolder(dirPrefix = '') {
  const base = String(dirPrefix || '').replace(/\/+$/, '');
  return promptDialog({
    title: base ? `在 ${base}/ 新建文件夹` : '新建文件夹',
    label: '文件夹路径',
    value: base ? `${base}/` : '',
    placeholder: '例如：assets、pages/blog',
    hint: '可带多级目录；空文件夹也会保留在文件树里。',
    confirmText: '创建',
    validate: (v) => {
      const p = String(v || '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
      if (!p) return '请输入文件夹名';
      if (p.includes('..') || p.includes('\\') || p.length > 120) return '路径不合法';
      if (!/^[\w\u4e00-\u9fa5][\w\u4e00-\u9fa5./ -]*$/.test(p)) return '文件夹名只能包含字母、数字、中文与 - _ . /';
      if (dirsOf(state.project).includes(p)) return '同名文件夹已存在';
      const files = treeFilesOf(state.project);
      if (files[p] !== undefined) return '同名文件已存在';
      return '';
    },
  });
}

/* ==========================================================================
   Projects view rendering
   ========================================================================== */

function renderQuickActions() {
  const items = [
    { icon: 'add', alt: '', title: '新建项目', desc: '从模板开始', act: 'new' },
    { icon: 'wand_stars', alt: 'alt3', title: 'AI 生成网页', desc: '描述想法即可生成', act: 'ai' },
    { icon: 'design_services', alt: 'alt1', title: '可视化编辑', desc: '点选元素改样式', act: 'visual' },
    { icon: 'deployed_code', alt: 'alt2', title: '打包项目', desc: 'APK 或 PWA WebApp', act: 'package' },
  ];
  const host = $('quickActions');
  host.innerHTML = items.map((it) => `
    <button class="quick-card" data-act="${it.act}">
      <span class="quick-ic ${it.alt}">${icon(it.icon)}</span>
      <span class="quick-text"><span class="quick-title">${it.title}</span><span class="quick-desc">${it.desc}</span></span>
    </button>`).join('');
  host.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => {
    const act = b.dataset.act;
    if (act === 'new') openTemplateSheet();
    else if (act === 'ai') ai.toggle();
    else if (act === 'visual') navigate('visual');
    else if (act === 'package') openPackageSheet();
  }));
}

function projectSize(p) {
  let bytes = 0;
  for (const v of Object.values(p.files || {})) bytes += new Blob([v || '']).size;
  return bytes;
}

/** Visual kind of a project for the mobile IDE-style cards. */
/** WebApp（可编译成 APK）的项目优先识别：绿色 + 安卓机器人 + APP 标签。 */
function isWebAppProject(p) {
  if (!p) return false;
  if (p.appType === 'webapp') return true;
  return Object.keys(p.files || {}).some((f) => /(^|\/)WebappManifest\.json$/i.test(f));
}

/** 由项目 id 生成合法默认包名（尾段必须以字母开头，避免随机 id 以数字开头时被校验拦截）。 */
function defaultPackageName(id) {
  let tail = String(id || 'app').replace(/[^a-z0-9]/gi, '').slice(-5).toLowerCase() || 'app';
  if (!/^[a-z]/.test(tail)) tail = 'app' + tail;
  return 'com.example.' + tail;
}

/** 所有项目都可进入编译/打包面板：Web 项目使用选定的 HTML / PHP 入口，WebApp 按清单。 */
function canPackageApk(p) {
  return !!p;
}

/** 菜单里是否展示「编译为 APK」：仅 WebApp 项目展示，Web 项目不出现该选项。 */
function showCompileApkMenu(p) {
  return isWebAppProject(p);
}

/** Web 源码目录：显式空字符串表示项目根目录（由纯 Web 项目编译转换而来）。 */
function webSourceDirOf(p, manifest, isWebApp) {
  if (manifest) return String(manifest.webSourcePath || '').replace(/^\/+|\/+$/g, '');
  if (!isWebApp) return '';
  const stored = p && p.webSourcePath !== undefined ? String(p.webSourcePath || '') : '';
  return stored.replace(/^\/+|\/+$/g, '') || WEBAPP_SOURCE_DIR;
}

/** Web 项目默认入口：优先项目当前入口，其次 index.php / index.html，否则项目内任意 HTML / PHP 页面。 */
function findDefaultEntry(files, sourceDir, wanted = '') {
  const f = files || {};
  const src = String(sourceDir || '').replace(/^\/+|\/+$/g, '');
  const dirs = [];
  if (src) dirs.push(src);
  dirs.push('');
  const w = String(wanted || '').trim().replace(/^\/+/, '');
  if (w && f[w] !== undefined && /\.(html?|php)$/i.test(w)) return w;
  for (const dir of dirs) {
    for (const name of ['index.php', 'index.html']) {
      const cand = dir ? `${dir}/${name}` : name;
      if (f[cand] !== undefined) return cand;
    }
  }
  const pages = Object.keys(f).filter((x) => /\.(html?|php)$/i.test(x)).sort((a, b) => a.localeCompare(b));
  return pages[0] || '';
}

function projectKindMeta(p) {
  // 项目类型图标固定只有两种：WebApp → 安卓机器人（绿色）；其余 Web 项目 → 经纬线地球
  if (isWebAppProject(p)) return { tag: 'APP', icon: 'android', cls: 'k-app' };
  return { tag: 'WEB', icon: 'language', cls: 'k-web' };
}

/** WebApp 卡片上的包名：取自项目根目录 WebappManifest.json 的 packageName（缺失时回退项目字段）。 */
function projectPkg(p) {
  const manifest = readWebappManifest(p?.files);
  return String(manifest?.packageName || p?.packageName || '').trim();
}

function formatMonthDay(ts) {
  const d = new Date(ts || Date.now());
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

function sortedProjects() {
  const q = (state.projectQuery || '').trim().toLowerCase();
  let list = [...state.projects];
  if (q) list = list.filter((p) => `${p.name || ''} ${p.description || ''}`.toLowerCase().includes(q));
  const mode = state.projectSort === 'name' ? 'name' : 'recent';
  const dir = state.projectSortReverse ? -1 : 1;
  list.sort((a, b) => {
    const cmp = mode === 'name'
      ? String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN', { numeric: true, sensitivity: 'base' })
      : (b.updatedAt || 0) - (a.updatedAt || 0);
    return cmp * dir;
  });
  return list;
}

function renderProjects() {
  const grid = $('projectGrid');
  const empty = $('projectsEmpty');
  const q = (state.projectQuery || '').trim();
  const list = sortedProjects();
  $('projectCount').textContent = state.projects.length
    ? (q ? `${list.length} / ${state.projects.length} 个项目` : `${state.projects.length} 个项目`) : '';
  if (!state.projects.length) {
    grid.innerHTML = '';
    empty.hidden = false;
    $('projectsEmptyIcon').innerHTML = icon('folder_open');
    return;
  }
  empty.hidden = true;
  if (!list.length) {
    grid.innerHTML = `<div class="projects-noresult">没有匹配「${esc(q)}」的项目</div>`;
    return;
  }
  grid.innerHTML = list.map((p) => {
    const isActive = state.project?.id === p.id;
    const meta = projectKindMeta(p);
    const isApp = meta.cls === 'k-app';
    const pkg = isApp ? projectPkg(p) : '';
    return `<article class="project-card ${isActive ? 'active' : ''} ${isApp ? 'is-app' : ''}" data-open="${esc(p.id)}" role="button" tabindex="0">
      <span class="pc-accent ${meta.cls}"></span>
      <span class="pc-icon ${meta.cls}">${icon(meta.icon)}</span>
      <div class="pc-title-wrap">
        <div class="pc-name">${esc(p.name)}</div>
        ${pkg ? `<div class="pc-meta">
          <span class="pc-pkg">${esc(pkg)}</span>
        </div>` : ''}
      </div>
      <div class="pc-side">
        <span class="pc-date">${formatMonthDay(p.updatedAt)}</span>
      </div>
    </article>`;
  }).join('');
  grid.querySelectorAll('[data-open]').forEach((card) => {
    let pressTimer = 0, longPressed = false;
    const cancelPress = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = 0; } };
    card.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      longPressed = false;
      cancelPress();
      pressTimer = setTimeout(() => {
        pressTimer = 0; longPressed = true;
        if (navigator.vibrate) { try { navigator.vibrate(12); } catch { /* */ } }
        openProjectMenu(card.dataset.open);
      }, 480);
    });
    card.addEventListener('pointerup', cancelPress);
    card.addEventListener('pointercancel', cancelPress);
    card.addEventListener('pointermove', (e) => { if (e.movementX || e.movementY) cancelPress(); });
    card.addEventListener('contextmenu', (e) => { e.preventDefault(); cancelPress(); openProjectMenu(card.dataset.open); });
    card.addEventListener('click', (e) => {
      if (longPressed) { longPressed = false; return; }
      if (e.target.closest('button')) return;
      openProject(card.dataset.open, { go: true });
    });
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter') openProject(card.dataset.open, { go: true }); });
  });
}

function openProjectMenu(id) {
  const p = state.projects.find((x) => x.id === id);
  if (!p) return;
  actionSheet(p.name, [
    { icon: 'code', label: '打开并编辑', desc: `${Object.keys(p.files).length} 个文件`, onClick: () => openProject(id, { go: true }) },
    { icon: 'design_services', label: '打开可视化编辑', onClick: async () => { await openProject(id, { go: false }); navigate('visual'); } },
    ...(showCompileApkMenu(p) ? [{ icon: 'android', label: '编译为 APK', desc: projectHasPhp(p) ? '内嵌 PHP 运行时，直接编译安装包' : '在 WebNeo 内直接编译安装包', onClick: async () => { await openProject(id, { go: false }); openPackageSheet(); } }] : []),
    { icon: 'tune', label: '项目设置', desc: `端口 ${clampPort(p.port)}${phpFiles(p).length ? ` · ${phpFiles(p).length} 个 PHP 文件` : ''}`, onClick: () => openProjectSettings(id) },
    { icon: 'edit', label: '重命名', onClick: async () => {
      const name = await promptDialog({ title: '重命名项目', value: p.name, confirmText: '保存', validate: (v) => (!v ? '请输入项目名称' : v.length > 40 ? '名称最多 40 个字符' : '') });
      if (!name) return;
      p.name = name; p.updatedAt = Date.now();
      await saveProject(p);
      if (state.project?.id === p.id) updateTopProject();
      renderProjects();
      toast('已重命名', { type: 'success' });
    } },
    { icon: 'content_copy', label: '复制一份', onClick: async () => {
      const copy = createProject({
        name: p.name + ' 副本', description: p.description, files: { ...p.files }, entry: p.entry, icon: p.icon,
        appType: p.appType, appName: p.appName, packageName: p.packageName,
        versionName: p.versionName, versionCode: p.versionCode, webSourcePath: p.webSourcePath,
        port: p.port,
      });
      await saveProject(copy);
      state.projects.unshift(copy);
      renderProjects();
      toast('已创建副本', { type: 'success' });
    } },
    { icon: 'download', label: '导出项目 JSON', onClick: () => { download(`${safeFileName(p.name)}.webneo.json`, exportProjectJson(p), 'application/json'); toast('已导出项目文件', { type: 'success' }); } },
    { icon: 'delete', label: '删除项目', danger: true, onClick: async () => {
      const ok = await confirmDialog({ title: `删除「${p.name}」？`, message: '项目文件将被永久删除，此操作无法撤销。', confirmText: '删除', danger: true });
      if (!ok) return;
      await db.delete('projects', id);
      state.projects = state.projects.filter((x) => x.id !== id);
      try {
        const chats = JSON.parse(localStorage.getItem('webneo.ai.chats.v1') || '{}');
        if (chats && chats[id]) { delete chats[id]; localStorage.setItem('webneo.ai.chats.v1', JSON.stringify(chats)); }
      } catch { /* */ }
      if (state.project?.id === id) {
        if (state.projects.length) await openProject(state.projects[0].id, { go: false });
        else { state.project = null; state.activeFile = null; editor?.reset(); ai?.setScope(null); updateTopProject(); }
        if (state.view !== 'projects') navigate('projects');
      }
      renderProjects();
      toast('项目已删除');
    } },
  ]);
}

/* ==========================================================================
   Binary assets (build outputs · icons)
   The text file map stays plain text; binaries live in project.binaries as
   { path: { mime, size, b64 } } so the APK produced by the compiler can be
   kept inside the project (build/app.apk) like an Android Studio project.
   ========================================================================== */

function binariesOf(project) { return (project && project.binaries) || {}; }
function isBinaryPath(path) { return !!state.project && binariesOf(state.project)[path] !== undefined; }
function treeFilesOf(project) {
  const out = { ...((project && project.files) || {}) };
  for (const path of Object.keys(binariesOf(project))) out[path] = '';
  return out;
}

/* ---- 空文件夹（文件是平铺的 path → 内容，目录需要单独记一份才能留住空目录） ---- */
function dirsOf(project) {
  const list = project && Array.isArray(project.dirs) ? project.dirs : [];
  return list.filter((d) => typeof d === 'string' && d && !d.includes('..'));
}

function addDirs(paths) {
  if (!state.project) return;
  const set = new Set(dirsOf(state.project));
  for (const p of paths) {
    const parts = String(p || '').split('/').filter(Boolean);
    let prefix = '';
    for (const part of parts) {
      prefix = prefix ? `${prefix}/${part}` : part;
      set.add(prefix);
    }
  }
  state.project.dirs = [...set].sort();
}

function dropDirsUnder(prefix) {
  if (!state.project) return;
  const p = String(prefix || '').replace(/\/+$/, '');
  state.project.dirs = dirsOf(state.project).filter((d) => d !== p && !d.startsWith(p + '/'));
}

/** 清理被搬空 / 删空的祖先目录（只清理既没有文件、也没有子目录的层级） */
function pruneEmptyAncestors(dirPath) {
  if (!state.project) return;
  const files = Object.keys(treeFilesOf(state.project));
  const keep = new Set(dirsOf(state.project));
  const parts = String(dirPath || '').split('/').filter(Boolean);
  const parents = [];
  let prefix = '';
  for (const part of parts) {
    prefix = prefix ? `${prefix}/${part}` : part;
    parents.push(prefix);
  }
  parents.pop();
  for (const p of parents.reverse()) {
    const hasFile = files.some((f) => f.startsWith(p + '/'));
    const hasSub = [...keep].some((d) => d !== p && d.startsWith(p + '/'));
    if (!hasFile && !hasSub) keep.delete(p);
  }
  state.project.dirs = [...keep].sort();
}

/** 展开某个目录的所有祖先（新建 / 引入后能看到结果） */
function expandDirPath(prefix) {
  const parts = String(prefix || '').split('/').filter(Boolean);
  let p = '';
  state.rootCollapsed = false;
  for (const part of parts) {
    p = p ? `${p}/${part}` : part;
    state.collapsedDirs.delete(p);
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || '');
      resolve(raw.indexOf(',') >= 0 ? raw.slice(raw.indexOf(',') + 1) : raw);
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(b64, mime = 'application/octet-stream') {
  const bin = atob(String(b64 || ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

const IMAGE_MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg',
  png: 'image/png', apng: 'image/apng', gif: 'image/gif', webp: 'image/webp',
  bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon', svg: 'image/svg+xml',
};
const EXT_MIME = {
  ...IMAGE_MIME_BY_EXT,
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
};

/** Extension wins over the picker-provided MIME so png/gif/apng/webp are never mislabeled as jpeg. */
function mimeFromPath(path, fallback = '') {
  const ext = String(path || '').split('.').pop().toLowerCase();
  return EXT_MIME[ext] || fallback || 'application/octet-stream';
}

function binaryMime(path, rec) {
  return mimeFromPath(path, rec && rec.mime);
}

function binaryBlob(path) {
  const rec = binariesOf(state.project)[path];
  if (!rec) return null;
  return base64ToBlob(rec.b64, binaryMime(path, rec));
}

function binaryKind(path) {
  const ext = String(path).split('.').pop().toLowerCase();
  if (ext === 'apk') return 'apk';
  if (Object.prototype.hasOwnProperty.call(IMAGE_MIME_BY_EXT, ext)) return 'image';
  if (ext === 'zip') return 'zip';
  return 'file';
}

function binaryIconName(path) {
  const kind = binaryKind(path);
  if (kind === 'apk') return 'android';
  if (kind === 'image') return 'image';
  if (kind === 'zip') return 'inventory_2';
  return 'description';
}

function isImageBinaryPath(path) {
  return !!state.project && binariesOf(state.project)[path] !== undefined && binaryKind(path) === 'image';
}

let treeThumbOwner = null;
let treeThumbUrls = new Map();
function revokeTreeThumbs() {
  for (const u of treeThumbUrls.values()) { try { URL.revokeObjectURL(u); } catch { /* */ } }
  treeThumbUrls.clear();
  treeThumbOwner = null;
}

/** File-tree image icons: show the real image once it loads; keep the album icon until then / on error. */
function hydrateTreeThumbs(host) {
  // Reuse one blob URL per image across tree re-renders, and only revoke when the project changes.
  // Revoking old URLs on every render breaks in-flight thumbnails (ERR_FILE_NOT_FOUND in console).
  if (treeThumbOwner !== state.project) {
    revokeTreeThumbs();
    treeThumbOwner = state.project;
  }
  host.querySelectorAll('img[data-thumb-path]').forEach((img) => {
    const path = img.dataset.thumbPath;
    const rec = binariesOf(state.project)[path];
    if (!rec || !rec.b64) return;
    let url = treeThumbUrls.get(path) || '';
    if (!url) {
      try {
        const blob = binaryBlob(path);
        if (blob) url = URL.createObjectURL(blob);
      } catch (err) {
        console.warn('[WebNeo] tree thumb blob failed:', err);
      }
      if (url) treeThumbUrls.set(path, url);
    }
    img.addEventListener('load', () => {
      img.classList.add('loaded');
      img.closest('.mt-ic-wrap')?.classList.add('has-thumb');
    }, { once: true });
    let triedData = false;
    img.addEventListener('error', () => {
      if (!triedData) {
        triedData = true;
        try { img.src = `data:${mimeFromPath(path, rec.mime)};base64,${rec.b64}`; return; } catch { /* */ }
      }
      img.remove();
    }, { once: true });
    img.src = url || `data:${mimeFromPath(path, rec.mime)};base64,${rec.b64}`;
  });
}

let imageViewerUrl = '';
function openImagePreview(path) {
  if (!state.project) return;
  const rec = binariesOf(state.project)[path];
  if (!rec || !rec.b64) { toast('图片数据不存在', { type: 'error' }); return; }
  const img = $('imageViewerImg');
  const layer = $('imageViewer');
  if (!img || !layer) { toast('图片查看器不可用', { type: 'error' }); return; }
  if (imageViewerUrl) { try { URL.revokeObjectURL(imageViewerUrl); } catch { /* */ } imageViewerUrl = ''; }
  let url = '';
  try {
    const blob = binaryBlob(path);
    if (blob) url = URL.createObjectURL(blob);
  } catch (err) {
    console.warn('[WebNeo] image preview blob failed:', err);
  }
  const imgMime = binaryMime(path, rec);
  const dataUrl = `data:${imgMime};base64,${rec.b64}`;
  img.onerror = () => {
    if (img.getAttribute('src') !== dataUrl) {
      try { img.src = dataUrl; return; } catch { /* */ }
    }
    toast('图片加载失败', { type: 'error' });
  };
  if (url) { imageViewerUrl = url; img.src = url; }
  else img.src = dataUrl;
  img.alt = path.split('/').pop();
  const name = $('imageViewerName');
  if (name) name.textContent = path.split('/').pop();
  const meta = $('imageViewerMeta');
  if (meta) meta.textContent = `${imgMime} · ${formatBytes(rec.size || rec.b64.length * 0.75)}`;
  layer.classList.add('open');
  layer.setAttribute('aria-hidden', 'false');
}

function closeImagePreview() {
  const layer = $('imageViewer');
  if (layer) { layer.classList.remove('open'); layer.setAttribute('aria-hidden', 'true'); }
  const img = $('imageViewerImg');
  if (img) { img.onerror = null; img.removeAttribute('src'); }
  if (imageViewerUrl) { try { URL.revokeObjectURL(imageViewerUrl); } catch { /* */ } imageViewerUrl = ''; }
}

/* ------------------------------ SVG preview FAB ------------------------------ */
let svgPreviewOpen = false;
let svgPreviewUrl = '';
let svgPreviewTimer = 0;

function isSvgActive() {
  return !!(state.project && state.activeFile && /\.svg$/i.test(state.activeFile) && state.project.files[state.activeFile] !== undefined);
}

function revokeSvgPreviewUrl() {
  if (svgPreviewUrl) { try { URL.revokeObjectURL(svgPreviewUrl); } catch { /* */ } svgPreviewUrl = ''; }
}

function refreshSvgPreview() {
  if (!svgPreviewOpen || !isSvgActive()) return;
  const content = state.project.files[state.activeFile] || '';
  revokeSvgPreviewUrl();
  svgPreviewUrl = URL.createObjectURL(new Blob([content], { type: 'image/svg+xml;charset=utf-8' }));
  const img = $('svgPreviewImg');
  if (img) img.src = svgPreviewUrl;
}

function scheduleSvgPreviewRefresh() {
  if (!svgPreviewOpen) return;
  clearTimeout(svgPreviewTimer);
  svgPreviewTimer = setTimeout(refreshSvgPreview, 180);
}

function syncSvgUi({ refresh = false } = {}) {
  const fab = $('svgFab');
  const pane = $('svgPreview');
  if (!fab || !pane) return;
  const ok = isSvgActive();
  if (!ok) {
    svgPreviewOpen = false;
    clearTimeout(svgPreviewTimer);
    revokeSvgPreviewUrl();
  }
  fab.hidden = !ok;
  pane.hidden = !(ok && svgPreviewOpen);
  if (ok) {
    fab.innerHTML = icon(svgPreviewOpen ? 'code' : 'visibility');
    const label = svgPreviewOpen ? '编辑 XML 代码' : '预览 SVG';
    fab.setAttribute('aria-label', label);
    fab.title = label;
    if (svgPreviewOpen && refresh) refreshSvgPreview();
  } else {
    fab.innerHTML = '';
  }
}

function toggleSvgPreview() {
  if (!isSvgActive()) return;
  svgPreviewOpen = !svgPreviewOpen;
  if (!svgPreviewOpen) revokeSvgPreviewUrl();
  syncSvgUi({ refresh: true });
}

async function putBinary(path, blob) {
  if (!state.project) return null;
  const b64 = await blobToBase64(blob);
  state.project.binaries = {
    ...binariesOf(state.project),
    [path]: { mime: mimeFromPath(path, blob.type || 'application/octet-stream'), size: blob.size, b64 },
  };
  markDirty();
  await saveProject(state.project);
  renderMobileTree();
  return state.project.binaries[path];
}

function removeBinary(path) {
  if (!state.project) return false;
  const next = { ...binariesOf(state.project) };
  if (next[path] === undefined) return false;
  delete next[path];
  state.project.binaries = next;
  markDirty();
  saveProject(state.project);
  renderMobileTree();
  return true;
}

/** Offer install / export / delete for a binary file (APK in build/, icon in icon/…). */
function openBinarySheet(path) {
  const rec = binariesOf(state.project)[path];
  if (!rec) return;
  const items = [];
  if (binaryKind(path) === 'apk') {
    items.push({ icon: 'android', label: '安装到本机', desc: '调用系统安装器（需允许安装未知应用）', onClick: () => installApkBlob(binaryBlob(path), path.split('/').pop()) });
  }
  items.push({ icon: 'download', label: '导出文件', desc: formatBytes(rec.size), onClick: () => download(path.split('/').pop(), binaryBlob(path), rec.mime) });
  items.push({ icon: 'content_copy', label: '复制文件路径', onClick: () => copyText(path).then(() => toast('已复制路径', { duration: 1200 })).catch(() => {}) });
  if (binaryKind(path) === 'image') {
    items.push({ icon: 'visibility', label: '查看图片', desc: '全屏查看原图', onClick: () => openImagePreview(path) });
    items.push({ icon: 'image', label: '设为应用图标', desc: '打包 APK 时使用这张图', onClick: async () => {
      state.project.iconPath = path;
      await saveProject(state.project);
      toast('已设为应用图标', { type: 'success' });
    } });
  }
  items.push({ icon: 'delete', label: '删除文件', danger: true, onClick: async () => {
    const ok = await confirmDialog({ title: `删除 ${path}？`, message: '该文件将从工程中移除，无法恢复。', confirmText: '删除', danger: true });
    if (ok) { removeBinary(path); toast('已删除 ' + path); }
  } });
  actionSheet(path, items);
}

/**
 * Hand an APK to the device: native shell → save into Downloads/WebNeo through the host store
 * (file.saveDownload) and launch the system installer (app.installApk). Plain browser → normal
 * download (browsers cannot launch installers).
 */
async function installApkBlob(blob, filename) {
  if (Host.native) {
    try {
      const b64 = await blobToBase64(blob);
      try {
        await Host.file.saveDownload(filename, b64, 'application/vnd.android.package-archive');
      } catch (err) {
        console.warn('[WebNeo] saveDownload failed', err);
      }
      await new Promise((r) => setTimeout(r, 700));
      try {
        await Host.app.installApk(filename);
      } catch (err) {
        toast('无法启动安装：' + (err && err.message ? err.message : err), { type: 'error' });
      }
    } catch (err) {
      toast('打包产物导出失败：' + (err && err.message ? err.message : err), { type: 'error' });
    }
    return 'bridge';
  }
  download(filename, blob, 'application/vnd.android.package-archive');
  toast('已开始下载 APK，请在文件管理器里点击安装', { type: 'success', duration: 3600 });
  return 'download';
}

function safeFileName(name) {
  return String(name || 'webneo').trim().replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'webneo';
}

/* ==========================================================================
   Code view: tabs, toolbar, editor
   ========================================================================== */

async function ensureEditor() {
  if (editorReady) { if (state.activeFile) syncEditorFile(); return; }
  if (!editor) return;
  try {
    $('editorLoading')?.classList.remove('hidden');
    await editor.init({
      fontSize: state.settings.fontSize,
      fontFamily: state.settings.fontFamily,
      tabSize: state.settings.tabSize,
      wordWrap: state.settings.wordWrap,
      minimap: state.settings.minimap,
      themeId: state.settings.editorTheme || 'auto',
      customThemes: state.settings.editorThemes || [],
    });
    editor.setTheme(isDarkMode(state.settings.themeMode), {
      themeId: state.settings.editorTheme || 'auto',
      customThemes: state.settings.editorThemes || [],
    });
    editorReady = true;
    attachLsp(monaco, { onChange: refreshProblemsChip, getProject: () => state.project });
    if (state.project) { ensureLspForProject(state.project); warmLspModels(state.project); }
    if (state.activeFile && state.project) { syncEditorFile(); ensureLspFor(state.activeFile); }
    $('editorLoading')?.classList.add('hidden');
    editor.layout();
  } catch (e) {
    console.error('[WebNeo] Monaco init failed:', e);
    const t = $('editorLoadingText');
    if (t) t.textContent = '本地 Monaco 加载失败：' + (e?.message || e) + '（请通过 HTTP 服务器访问，而不是直接用 file:// 打开）';
  }
}

/* ---------------------- VS Code-style editor tabs ---------------------- */

function sortedProjectPaths(project) {
  const entry = project?.entry;
  const order = { html: 0, css: 1, js: 2, php: 3, json: 4, md: 5, svg: 6, txt: 7 };
  return Object.keys(project?.files || {}).sort((a, b) => {
    if (a === entry) return -1;
    if (b === entry) return 1;
    return (order[fileKind(a)] ?? 9) - (order[fileKind(b)] ?? 9) || a.localeCompare(b);
  });
}

/** Restore open editor tabs for a project (older projects without saved tabs open all files). */
function applyProjectTabs(p) {
  const files = p?.files || {};
  const entry = p.entry && files[p.entry] !== undefined ? p.entry : (Object.keys(files)[0] || null);
  state.dirtyFiles = new Set();
  if (Array.isArray(p.openTabs)) {
    state.openTabs = p.openTabs.filter((f) => files[f] !== undefined);
    state.activeFile = p.activeFile && state.openTabs.includes(p.activeFile) ? p.activeFile : (state.openTabs[0] || null);
  } else {
    state.openTabs = sortedProjectPaths(p);
    state.activeFile = entry && state.openTabs.includes(entry) ? entry : (state.openTabs[0] || null);
  }
  p.openTabs = [...state.openTabs];
}

function persistTabs() {
  if (!state.project) return;
  state.project.openTabs = [...state.openTabs];
  state.project.activeFile = state.activeFile || null;
  persistProject();
}

function updateTabDirtyUI() {
  const host = $('fileTabs');
  if (!host) return;
  host.querySelectorAll('.file-tab').forEach((tab) => {
    tab.classList.toggle('dirty', state.dirtyFiles.has(tab.dataset.file));
  });
}

function updateEditorEmptyState() {
  const empty = $('editorEmpty');
  if (!empty) return;
  const show = !!state.project && (!state.activeFile || state.project.files[state.activeFile] === undefined);
  empty.hidden = !show;
  if (show) {
    const mobile = isCompactLayout();
    const btn = $('editorEmptyBtn');
    if (btn) btn.innerHTML = mobile ? `${icon('folder_open')}<span>打开文件树</span>` : `${icon('folder_open')}<span>选择文件</span>`;
  }
}

function closeTabsList(paths) {
  if (!state.project) return;
  const closing = new Set(paths.filter((p) => state.openTabs.includes(p)));
  if (!closing.size) return;
  const oldTabs = state.openTabs;
  const activeIdx = oldTabs.indexOf(state.activeFile);
  state.openTabs = oldTabs.filter((p) => !closing.has(p));
  closing.forEach((p) => state.dirtyFiles.delete(p));
  if (closing.has(state.activeFile)) {
    let next = null;
    for (let i = activeIdx; i >= 0 && i < oldTabs.length && activeIdx >= 0; i++) { if (!closing.has(oldTabs[i])) { next = oldTabs[i]; break; } }
    if (!next) for (let i = activeIdx - 1; i >= 0; i--) { if (!closing.has(oldTabs[i])) { next = oldTabs[i]; break; } }
    state.activeFile = next || null;
    if (next) { syncEditorFile(); updateLangStatus(); } else { editor?.openFile(null); updateLangStatus(); }
    if (isSplitActive()) refreshSplitPreview();
  }
  renderFileTabs();
  persistTabs();
}

function closeTab(path) {
  if (!state.openTabs.includes(path)) return;
  closeTabsList([path]);
}

function closeOtherTabs(path) {
  closeTabsList(state.openTabs.filter((p) => p !== path));
  if (state.project?.files[path] !== undefined && state.activeFile !== path) setActiveFile(path);
}

function closeTabsToRight(path) {
  const idx = state.openTabs.indexOf(path);
  if (idx < 0) return;
  closeTabsList(state.openTabs.slice(idx + 1));
}

function closeSavedTabs() {
  closeTabsList(state.openTabs.filter((p) => !state.dirtyFiles.has(p)));
}

function closeAllTabs() {
  closeTabsList([...state.openTabs]);
}

function cycleTab(dir) {
  if (!state.project || state.openTabs.length < 2) return;
  const idx = state.openTabs.indexOf(state.activeFile);
  const n = (idx + dir + state.openTabs.length) % state.openTabs.length;
  setActiveFile(state.openTabs[n], { focus: true });
}

function dismissTabMenu() {
  document.querySelectorAll('.tab-ctx').forEach((el) => el.remove());
}

let ghostClickCleanup = null;
/** Swallow the synthetic click fired when a long-press finger lifts, so the freshly opened menu stays open. */
function armGhostClickGuard() {
  if (ghostClickCleanup) ghostClickCleanup();
  let timer = null;
  const guard = (e) => {
    e.stopPropagation();
    e.preventDefault();
    cleanup();
  };
  const onUp = () => {
    // Give the browser a beat to dispatch the synthetic click after pointerup, then disarm.
    clearTimeout(timer);
    timer = setTimeout(cleanup, 500);
  };
  const cleanup = () => {
    clearTimeout(timer);
    document.removeEventListener('click', guard, true);
    document.removeEventListener('pointerup', onUp, true);
    document.removeEventListener('pointercancel', onUp, true);
    if (ghostClickCleanup === cleanup) ghostClickCleanup = null;
  };
  document.addEventListener('click', guard, true);
  document.addEventListener('pointerup', onUp, true);
  document.addEventListener('pointercancel', onUp, true);
  timer = setTimeout(cleanup, 6000);
  ghostClickCleanup = cleanup;
}

function openTabContextMenu(path, x, y) {
  if (!state.project || state.project.files[path] === undefined) return;
  dismissTabMenu();
  const idx = state.openTabs.indexOf(path);
  const hasRight = idx >= 0 && idx < state.openTabs.length - 1;
  const hasSaved = state.openTabs.some((p) => !state.dirtyFiles.has(p));
  const items = [
    { icon: 'close', label: '关闭', hint: 'Ctrl+W', run: () => closeTab(path) },
    { icon: 'select_all', label: '关闭其他标签', run: () => closeOtherTabs(path) },
    { icon: 'chevron_right', label: '关闭右侧标签', disabled: !hasRight, run: () => closeTabsToRight(path) },
    { icon: 'save', label: '关闭已保存标签', disabled: !hasSaved, run: () => closeSavedTabs() },
    { icon: 'delete_forever', label: '全部关闭', run: () => closeAllTabs() },
    { sep: true },
    { icon: 'folder_open', label: '在文件树中定位', run: () => {
      if (state.activeFile !== path) setActiveFile(path);
      if (isCompactLayout()) openMobileDrawer();
      else openFilePicker();
    } },
    { icon: 'content_copy', label: '复制文件路径', run: () => copyText(path).then(() => toast('已复制路径', { duration: 1200 })).catch(() => {}) },
  ];
  const menu = document.createElement('div');
  menu.className = 'tab-ctx';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = items.map((it) => {
    if (it.sep) return '<div class="tab-ctx-sep"></div>';
    return `<button type="button" class="tab-ctx-item" role="menuitem" ${it.disabled ? 'disabled' : ''} data-label="${esc(it.label)}">
      ${icon(it.icon)}<span>${esc(it.label)}</span>${it.hint ? `<kbd>${esc(it.hint)}</kbd>` : ''}</button>`;
  }).join('');
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  menu.querySelectorAll('.tab-ctx-item').forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const it = items.find((x) => x.label === btn.dataset.label);
    dismissTabMenu();
    it?.run?.();
  }));
  const off = (e) => {
    if (e.type === 'keydown' && e.key !== 'Escape') return;
    if (e.type === 'pointerdown' && menu.contains(e.target)) return;
    dismissTabMenu();
    document.removeEventListener('pointerdown', off, true);
    document.removeEventListener('keydown', off, true);
    window.removeEventListener('resize', off);
    window.removeEventListener('scroll', off, true);
  };
  setTimeout(() => {
    document.addEventListener('pointerdown', off, true);
    document.addEventListener('keydown', off, true);
    window.addEventListener('resize', off);
    window.addEventListener('scroll', off, true);
  }, 0);
}

function openFilePicker() {
  if (!state.project) return;
  const paths = sortedProjectPaths(state.project);
  const items = paths.map((p) => {
    const kind = fileKind(p);
    return {
      icon: kind === 'html' ? 'code' : fileIconName(p),
      label: p,
      desc: state.openTabs.includes(p) ? '已打开' : '点击在编辑器中打开',
      trailing: p === state.activeFile ? '当前' : '',
      onClick: () => { setActiveFile(p); if (state.view !== 'code') navigate('code'); },
    };
  });
  actionSheet('全部文件', items.length ? items : [{ icon: 'note_add', label: '还没有文件', onClick: () => {} }]);
}

function renderFileTabs() {
  const host = $('fileTabs');
  if (!host) return;
  dismissTabMenu();
  if (!state.project) {
    host.innerHTML = '';
    svgPreviewOpen = false;
    revokeSvgPreviewUrl();
    syncSvgUi();
    updateEditorEmptyState();
    renderMobileTree();
    return;
  }
  const files = state.project.files || {};
  // Drop tabs whose files were deleted, and keep the active tab among the open ones.
  state.openTabs = state.openTabs.filter((p) => files[p] !== undefined);
  if (state.activeFile && files[state.activeFile] === undefined) state.activeFile = null;
  const tabs = state.openTabs;

  host.innerHTML = tabs.map((p) => {
    const kind = fileKind(p);
    const active = p === state.activeFile;
    const dirty = state.dirtyFiles.has(p);
    const name = p.split('/').pop();
    const ic = kind === 'html' ? 'code' : fileIconName(p);
    return `<div class="file-tab ${active ? 'active' : ''} ${dirty ? 'dirty' : ''}" role="tab" tabindex="${active ? 0 : -1}" aria-selected="${active}" draggable="true" data-file="${esc(p)}" title="${esc(p)}">
      ${icon(ic, 'ft-icon k-' + kind)}
      <span class="ft-name">${esc(name)}</span>
      <span class="ft-dirty" aria-hidden="true"></span>
      <span class="ft-close" role="button" aria-label="关闭 ${esc(p)}" title="关闭" data-close="${esc(p)}">${icon('close')}</span>
    </div>`;
  }).join('')
    + `<button class="file-tab-all" id="tabAllFiles" aria-label="全部文件" title="全部文件">${icon('folder_open')}</button>`;

  let dragPath = null;
  let pressTimer = null;
  let pressStart = null;
  let suppressClick = false;

  const clearDragMarks = () => host.querySelectorAll('.file-tab').forEach((t) => t.classList.remove('drag-over-left', 'drag-over-right', 'dragging'));

  host.querySelectorAll('.file-tab').forEach((tab) => {
    const path = tab.dataset.file;
    tab.addEventListener('click', (e) => {
      if (suppressClick) { suppressClick = false; return; }
      if (e.target.closest('[data-close]')) {
        e.stopPropagation();
        closeTab(path);
        return;
      }
      setActiveFile(path);
      if (isSplitActive()) refreshSplitPreview();
    });
    tab.querySelector('[data-close]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(path);
    });
    tab.addEventListener('auxclick', (e) => {
      if (e.button === 1) { e.preventDefault(); closeTab(path); }
    });
    tab.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openTabContextMenu(path, e.clientX, e.clientY);
    });
    // Touch long-press opens the tab context menu (VS Code-like actions).
    tab.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest('[data-close]')) return;
      if (e.button !== undefined && e.button !== 0) return;
      suppressClick = false;
      pressStart = { x: e.clientX, y: e.clientY };
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => {
        pressTimer = null;
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 700);
        armGhostClickGuard();
        openTabContextMenu(path, pressStart.x, pressStart.y);
      }, 480);
    });
    const cancelPress = (e) => {
      if (!pressStart) return;
      if (!e) { clearTimeout(pressTimer); pressTimer = null; pressStart = null; return; }
      if (Math.abs(e.clientX - pressStart.x) > 10 || Math.abs(e.clientY - pressStart.y) > 10) {
        clearTimeout(pressTimer); pressTimer = null; pressStart = null;
      }
    };
    tab.addEventListener('pointermove', cancelPress);
    tab.addEventListener('pointerup', () => { clearTimeout(pressTimer); pressTimer = null; pressStart = null; });
    tab.addEventListener('pointercancel', () => { clearTimeout(pressTimer); pressTimer = null; pressStart = null; });

    // Desktop drag & drop reorder
    tab.addEventListener('dragstart', (e) => {
      clearTimeout(pressTimer); pressTimer = null; pressStart = null;
      dragPath = path;
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', path); } catch { /* */ }
      tab.classList.add('dragging');
      dismissTabMenu();
    });
    tab.addEventListener('dragover', (e) => {
      if (!dragPath || dragPath === path) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const r = tab.getBoundingClientRect();
      const after = e.clientX > r.left + r.width / 2;
      host.querySelectorAll('.file-tab').forEach((t) => { if (t !== tab) t.classList.remove('drag-over-left', 'drag-over-right'); });
      tab.classList.toggle('drag-over-left', !after);
      tab.classList.toggle('drag-over-right', after);
    });
    tab.addEventListener('dragleave', () => tab.classList.remove('drag-over-left', 'drag-over-right'));
    tab.addEventListener('drop', (e) => {
      e.preventDefault();
      const after = tab.classList.contains('drag-over-right');
      clearDragMarks();
      if (!dragPath || dragPath === path) { dragPath = null; return; }
      const from = state.openTabs.indexOf(dragPath);
      if (from < 0) { dragPath = null; return; }
      state.openTabs.splice(from, 1);
      const target = state.openTabs.indexOf(path);
      state.openTabs.splice(after ? target + 1 : target, 0, dragPath);
      dragPath = null;
      renderFileTabs();
      persistTabs();
    });
    tab.addEventListener('dragend', () => { dragPath = null; clearDragMarks(); });
  });

  host.querySelector('#tabAllFiles')?.addEventListener('click', openFilePicker);

  requestAnimationFrame(() => {
    const activeEl = host.querySelector('.file-tab.active');
    if (activeEl) {
      const l = activeEl.offsetLeft;
      const r = l + activeEl.offsetWidth;
      if (l < host.scrollLeft) host.scrollLeft = Math.max(0, l - 8);
      else if (r > host.scrollLeft + host.clientWidth) host.scrollLeft = r - host.clientWidth + 8;
    }
    updateEditorEmptyState();
  });
  renderMobileTree();
}

function defaultContentForExt(path) {
  const ext = (path.split('.').pop() || '').toLowerCase();
  if (ext === 'html' || ext === 'htm') return `<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <title>${esc((path.split('/').pop() || '新页面').replace(/\.[^.]+$/, ''))}</title>\n  <link rel="stylesheet" href="styles.css">\n</head>\n<body>\n  <h1>新页面</h1>\n  <p>开始编写你的内容吧。</p>\n</body>\n</html>\n`;
  if (ext === 'css') return `/* ${path} */\n`;
  if (ext === 'js' || ext === 'mjs') return `// ${path}\n`;
  if (ext === 'json' || ext === 'webmanifest') return `{\n  \n}\n`;
  if (ext === 'md') return `# 标题\n\n在这里写 Markdown 内容。\n`;
  if (ext === 'svg') return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="#1E8FFF" stroke-width="2"/></svg>\n`;
  return '';
}

function renderCodeToolbar() {
  const host = $('codeToolbar');
  if (!host) return;
  const splitActive = isSplitActive();
  const items = [
    { key: 'undo', icon: 'undo', title: '撤销' },
    { key: 'redo', icon: 'redo', title: '重做' },
    { key: 'find', icon: 'search', title: '查找' },
    { sep: true },
    { key: 'format', icon: 'format_align_left', title: '格式化', label: '格式化' },
    { key: 'problems', icon: 'bug_report', title: '问题', label: '问题' },
    { sep: true },
    { key: 'split', icon: 'right_panel_open', title: '分屏预览', label: '分屏', active: splitActive, cls: 'split-only' },
    { key: 'palette', icon: 'bolt', title: '命令面板', label: '命令' },
  ];
  const html = items.map((it) => {
    if (it.sep) return '<span class="tool-sep"></span>';
    return `<button class="tool-btn ${it.active ? 'accent' : ''} ${it.cls || ''}" data-tool="${it.key}" title="${it.title}">${icon(it.icon)}<span>${it.label || it.title}</span></button>`;
  }).join('') + (pluginHost.getToolbars().length ? '<span class="tool-sep"></span>' : '') + pluginHost.getToolbars().map((t, i) =>
    `<button class="tool-btn accent" data-plugin-tool="${i}" title="${esc(t.title)}">${icon(t.icon)}<span>${esc(t.label || t.title)}</span></button>`).join('');
  host.innerHTML = html;
  host.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => runCoreTool(b.dataset.tool)));
  host.querySelectorAll('[data-plugin-tool]').forEach((b) => b.addEventListener('click', () => {
    const t = pluginHost.getToolbars()[Number(b.dataset.pluginTool)];
    try { t?.run(); } catch (e) { toast('插件命令出错：' + e.message, { type: 'error' }); }
  }));
}

function runCoreTool(key) {
  if (key === 'undo') editor?.undo();
  else if (key === 'redo') editor?.redo();
  else if (key === 'find') editor?.find();
  else if (key === 'format') doFormat();
  else if (key === 'problems') openProblemsSheet();
  else if (key === 'split') toggleSplit();
  else if (key === 'palette') openCommandPalette();
}

async function doFormat() {
  if (!editorReady || !state.activeFile) return;
  const ok = await editor.format();
  if (ok) { toast('已格式化', { type: 'success', duration: 1200 }); }
  else toast('当前文件暂不支持自动格式化');
}

/* ---------------------- 编辑工具栏（符号栏最左工具按钮） ---------------------- */

const SYMBOL_TOOLS = [
  { key: 'search', icon: 'search', label: '搜索', title: '在当前文件中搜索' },
  { key: 'color', icon: 'palette', label: '颜色', title: '选择颜色并插入色值' },
  { key: 'path', icon: 'folder_open', label: '路径', title: '选择项目文件路径并插入' },
  { key: 'codec', icon: 'lock', label: '加密/编码', title: '加密 / 编码工具' },
  { key: 'copyLine', icon: 'content_copy', label: '复制行', title: '复制当前行或选中的行' },
  { key: 'pasteLine', icon: 'content_paste', label: '粘贴行', title: '在当前行下方粘贴为新行' },
  { key: 'deleteLine', icon: 'delete', label: '删除行', title: '删除当前行或选中的行' },
  { key: 'clearLine', icon: 'remove', label: '清空行', title: '清空当前行内容，保留空行' },
  { key: 'format', icon: 'format_align_left', label: '格式化', title: '格式化当前文件' },
];

function initSymbolToolbar() {
  const bar = $('symbolToolbar');
  const toggle = $('quickToolToggle');
  if (!bar || !toggle || bar.dataset.ready === '1') return;
  bar.dataset.ready = '1';
  bar.innerHTML = SYMBOL_TOOLS.map((t) =>
    `<button type="button" class="symbol-tool" data-symbol-tool="${t.key}" title="${esc(t.title)}">${icon(t.icon)}<span>${esc(t.label)}</span></button>`
  ).join('');
  toggle.innerHTML = icon('handyman');
  // 保持编辑器输入框焦点：点击工具按钮/开关时不让按钮夺走焦点，避免软键盘收起
  const keepEditorDomFocus = (ev) => {
    if (ev.cancelable) ev.preventDefault();
  };
  toggle.addEventListener('mousedown', keepEditorDomFocus);
  bar.addEventListener('mousedown', (ev) => {
    if (ev.target.closest('button')) keepEditorDomFocus(ev);
  });
  const setOpen = (open) => {
    bar.hidden = !open;
    toggle.classList.toggle('active', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggle.setAttribute('aria-label', open ? '关闭编辑工具栏' : '打开编辑工具栏');
    toggle.title = open ? '关闭编辑工具栏' : '编辑工具栏';
  };
  toggle.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    setOpen(bar.hidden);
  });
  bar.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-symbol-tool]');
    if (!btn) return;
    ev.preventDefault();
    runSymbolTool(btn.dataset.symbolTool);
  });
}

function requireEditorReady() {
  if (!editorReady || !editor || !state.activeFile) {
    toast('编辑器尚未就绪，请稍候');
    return false;
  }
  return true;
}

function runSymbolTool(key) {
  if (key === 'search') { if (requireEditorReady()) editor.find(); return; }
  if (key === 'format') { doFormat(); return; }
  if (key === 'color') { openColorToolSheet(); return; }
  if (key === 'path') { openPathToolSheet(); return; }
  if (key === 'codec') { openCodecToolSheet(); return; }
  if (key === 'copyLine') { copyCurrentLine(); return; }
  if (key === 'pasteLine') { pasteLineBelow(); return; }
  if (key === 'deleteLine') { deleteCurrentLines(); return; }
  if (key === 'clearLine') { clearCurrentLines(); return; }
}

/* ---- 颜色选择 ---- */
const TOOL_COLOR_PRESETS = ['#1E8FFF', '#0EA5E9', '#22C55E', '#F59E0B', '#EF4444', '#A855F7', '#EC4899', '#111827', '#6B7280', '#FFFFFF'];

function openColorToolSheet() {
  if (!requireEditorReady()) return;
  const initial = '#1E8FFF';
  const swatches = TOOL_COLOR_PRESETS.map((c) =>
    `<button type="button" class="color-tool-swatch" data-color="${c}" style="background:${c}" title="${c}" aria-label="${c}"></button>`
  ).join('');
  const sh = openSheet({
    title: '选择颜色',
    subtitle: '选取颜色后插入当前光标位置',
    content: `<div class="symbol-sheet">
      <div class="color-tool-row">
        <input class="color-tool-pick" id="toolColorPick" type="color" value="${initial}" aria-label="颜色选择器">
        <div class="color-tool-hex">
          <label class="tool-field-label" for="toolColorHex">十六进制色值</label>
          <input class="inp" id="toolColorHex" value="${initial}" maxlength="9" spellcheck="false" autocomplete="off" placeholder="#1E8FFF">
        </div>
      </div>
      <div>
        <span class="tool-field-label">常用颜色</span>
        <div class="color-tool-swatches">${swatches}</div>
      </div>
      <p class="tool-hint">支持 <code class="inline-code">#RGB</code>、<code class="inline-code">#RRGGBB</code> 与带透明度的 <code class="inline-code">#RRGGBBAA</code>，会按原文插入到编辑器光标处。</p>
    </div>`,
    actions: [
      { label: '取消', icon: 'close', onClick: () => {} },
      { label: '插入颜色', icon: 'auto_fix_high', variant: 'filled', onClick: () => {
        if (!requireEditorReady()) return;
        const raw = String(sh.body.querySelector('#toolColorHex')?.value || '').trim();
        const hex = raw.startsWith('#') ? raw : `#${raw}`;
        if (!/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) {
          toast('请输入有效的十六进制颜色，例如 #1E8FFF');
          return false;
        }
        editor.insertText(hex.toUpperCase());
        toast(`已插入颜色 ${hex.toUpperCase()}`, { type: 'success', duration: 1200 });
        return true;
      } },
    ],
  });
  const pick = sh.body.querySelector('#toolColorPick');
  const hexInput = sh.body.querySelector('#toolColorHex');
  pick?.addEventListener('input', () => { if (hexInput) hexInput.value = pick.value.toUpperCase(); });
  hexInput?.addEventListener('input', () => {
    const v = hexInput.value.trim();
    if (/^#?[0-9a-f]{6}$/i.test(v) && pick) pick.value = `#${v.replace('#', '')}`.toLowerCase();
  });
  sh.body.querySelectorAll('.color-tool-swatch').forEach((b) => b.addEventListener('click', () => {
    const c = b.dataset.color;
    if (pick) pick.value = c.toLowerCase();
    if (hexInput) hexInput.value = c;
  }));
}

/* ---- 选择文件路径（文件树 / 文件管理器式选择窗口） ---- */
function openPathToolSheet() {
  if (!requireEditorReady()) return;
  const project = state.project || {};
  const fileMap = treeFilesOf(project);
  const filePaths = Object.keys(fileMap);
  if (!filePaths.length) { toast('当前项目还没有文件'); return; }

  const allDirs = new Set(dirsOf(project).filter(Boolean));
  for (const path of filePaths) {
    const parts = String(path).split('/').filter(Boolean);
    for (let i = 1; i < parts.length; i++) allDirs.add(parts.slice(0, i).join('/'));
  }
  const childDirsOf = (dir) => [...allDirs].filter((d) => {
    if (!d) return false;
    if (!dir) return !d.includes('/');
    return d.startsWith(dir + '/') && !d.slice(dir.length + 1).includes('/');
  }).sort((a, b) => a.localeCompare(b, 'zh'));
  const childFilesOf = (dir) => filePaths.filter((path) => {
    const idx = path.lastIndexOf('/');
    const parent = idx < 0 ? '' : path.slice(0, idx);
    return parent === dir;
  }).sort((a, b) => a.localeCompare(b, 'zh'));

  let currentDir = '';
  const sh = openSheet({
    title: '选择文件路径',
    subtitle: '点击文件夹进入，点击文件插入路径到当前光标位置',
    className: 'sheet-path-picker',
    content: `<div class="path-picker">
      <div class="path-picker-bar">
        <button type="button" class="path-picker-up" id="pathPickerUp" aria-label="返回上级目录" title="返回上级目录">${icon('arrow_upward')}</button>
        <div class="path-picker-crumbs" id="pathPickerCrumbs" aria-label="当前目录"></div>
      </div>
      <div class="path-picker-list" id="pathPickerList" role="listbox" aria-label="项目文件列表"></div>
      <div class="path-picker-foot">
        <span class="path-picker-tip">${icon('touch_app')} 点击文件直接插入路径</span>
        <button type="button" class="path-picker-use-dir" id="pathPickerUseDir" hidden>${icon('folder_open')}<span>插入此目录</span></button>
      </div>
    </div>`,
  });

  const upBtn = sh.body.querySelector('#pathPickerUp');
  const crumbsEl = sh.body.querySelector('#pathPickerCrumbs');
  const listEl = sh.body.querySelector('#pathPickerList');
  const useDirBtn = sh.body.querySelector('#pathPickerUseDir');

  const insertAndClose = (value) => {
    if (!requireEditorReady()) return;
    editor.insertText(value);
    sh.close();
    toast(`已插入路径 ${value}`, { type: 'success', duration: 1300 });
  };

  const render = () => {
    const segs = currentDir ? currentDir.split('/') : [];
    const crumbParts = [`<button type="button" class="path-crumb ${!currentDir ? 'active' : ''}" data-crumb="">根目录</button>`];
    let acc = '';
    segs.forEach((seg, i) => {
      acc = acc ? `${acc}/${seg}` : seg;
      crumbParts.push('<span class="path-crumb-sep">/</span>');
      crumbParts.push(`<button type="button" class="path-crumb ${i === segs.length - 1 ? 'active' : ''}" data-crumb="${esc(acc)}">${esc(seg)}</button>`);
    });
    crumbsEl.innerHTML = crumbParts.join('');
    upBtn.disabled = !currentDir;
    useDirBtn.hidden = !currentDir;

    const dirs = childDirsOf(currentDir);
    const files = childFilesOf(currentDir);
    const bins = binariesOf(project);
    const rows = [];
    for (const dir of dirs) {
      const name = dir.split('/').pop();
      const count = childDirsOf(dir).length + childFilesOf(dir).length;
      rows.push(`<button type="button" class="path-row path-row-dir" data-path-dir="${esc(dir)}" title="进入文件夹 ${esc(name)}">
        ${icon('folder', 'mt-folder path-dir-ic')}
        <span class="path-row-name">${esc(name)}</span>
        <span class="path-row-meta">${count} 项</span>
        ${icon('chevron_right', 'path-row-chev')}
      </button>`);
    }
    for (const path of files) {
      const name = path.split('/').pop();
      const isBin = bins[path] !== undefined;
      const kind = isBin ? binaryKind(path) : fileKind(path);
      const icName = isBin ? binaryIconName(path) : (kind === 'html' ? 'code' : fileIconName(path));
      const meta = isBin ? formatBytes(bins[path]?.size || 0) : '插入路径';
      rows.push(`<button type="button" class="path-row path-row-file" data-path-file="${esc(path)}" title="插入 ${esc(path)}">
        ${icon(icName, 'mt-ficon k-' + kind)}
        <span class="path-row-name">${esc(name)}</span>
        <span class="path-row-meta">${esc(meta)}</span>
      </button>`);
    }
    listEl.innerHTML = rows.length ? rows.join('') : '<div class="path-picker-empty">此目录暂无文件</div>';
    listEl.scrollTop = 0;
  };

  upBtn.addEventListener('click', () => {
    if (!currentDir) return;
    const idx = currentDir.lastIndexOf('/');
    currentDir = idx < 0 ? '' : currentDir.slice(0, idx);
    render();
  });
  crumbsEl.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-crumb]');
    if (!b) return;
    currentDir = b.dataset.crumb || '';
    render();
  });
  useDirBtn.addEventListener('click', () => {
    if (currentDir) insertAndClose(currentDir);
  });
  listEl.addEventListener('click', (ev) => {
    const dirBtn = ev.target.closest('[data-path-dir]');
    if (dirBtn) { currentDir = dirBtn.dataset.pathDir || ''; render(); return; }
    const fileBtn = ev.target.closest('[data-path-file]');
    if (fileBtn) insertAndClose(fileBtn.dataset.pathFile || '');
  });
  render();
}

/* ---- 加密 / 编码工具 ---- */
const CODEC_MODES = [
  ['b64enc', 'Base64 编码'],
  ['b64dec', 'Base64 解码'],
  ['urlenc', 'URL 编码'],
  ['urldec', 'URL 解码'],
  ['hexenc', 'HEX 编码'],
  ['hexdec', 'HEX 解码'],
  ['rot13', 'ROT13 加密 / 解密'],
  ['sha256', 'SHA-256 哈希'],
];

function _utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function _base64ToUtf8(str) {
  const clean = str.replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

async function transformCodec(mode, input) {
  const text = String(input ?? '');
  if (mode === 'b64enc') return _utf8ToBase64(text);
  if (mode === 'b64dec') {
    if (!text.trim()) return '';
    try { return _base64ToUtf8(text); } catch { throw new Error('不是有效的 Base64 文本'); }
  }
  if (mode === 'urlenc') return encodeURIComponent(text);
  if (mode === 'urldec') {
    try { return decodeURIComponent(text); } catch { throw new Error('不是有效的 URL 编码文本'); }
  }
  if (mode === 'hexenc') {
    const bytes = new TextEncoder().encode(text);
    let out = '';
    for (const b of bytes) out += b.toString(16).padStart(2, '0');
    return out;
  }
  if (mode === 'hexdec') {
    const clean = text.replace(/\s+/g, '');
    if (!clean) return '';
    if (!/^[0-9a-f]+$/i.test(clean) || clean.length % 2) throw new Error('不是有效的 HEX 文本（应为偶数位 0-9a-f）');
    const bytes = new Uint8Array(clean.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
  if (mode === 'rot13') {
    return text.replace(/[a-zA-Z]/g, (ch) => {
      const base = ch <= 'Z' ? 65 : 97;
      return String.fromCharCode(((ch.charCodeAt(0) - base + 13) % 26) + base);
    });
  }
  if (mode === 'sha256') {
    if (!(globalThis.crypto && globalThis.crypto.subtle)) throw new Error('当前环境不支持 WebCrypto，无法计算 SHA-256');
    const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('未知的转换类型');
}

function openCodecToolSheet() {
  if (!requireEditorReady()) return;
  const selected = editor.getSelectedText ? editor.getSelectedText() : '';
  const initial = selected || (editor.getCurrentLineText ? editor.getCurrentLineText() : '') || '';
  const modeOptions = CODEC_MODES.map(([v, l]) => ({ value: v, label: l }));
  const sh = openSheet({
    title: '加密 / 编码工具',
    subtitle: '对文本做编码、解码或哈希，可一键插回编辑器',
    content: `<div class="symbol-sheet">
      <div class="codec-mode-row">
        <label class="tool-field-label" for="codecMode" style="margin:0;flex:none;">转换方式</label>
        ${md3SelectHtml({ id: 'codecMode', value: modeOptions[0]?.value || '', options: modeOptions, attrs: 'aria-label="转换方式"' })}
      </div>
      <div>
        <label class="tool-field-label" for="codecInput">输入文本</label>
        <textarea class="codec-textarea" id="codecInput" spellcheck="false" placeholder="输入要转换的文本">${esc(initial)}</textarea>
      </div>
      <div>
        <label class="tool-field-label" for="codecOutput">转换结果</label>
        <textarea class="codec-textarea" id="codecOutput" spellcheck="false" readonly placeholder="结果会显示在这里"></textarea>
      </div>
      <p class="tool-hint">SHA-256 为不可逆哈希；Base64 / URL / HEX / ROT13 支持编码与解码。</p>
    </div>`,
    actions: [
      { label: '复制结果', icon: 'content_copy', keepOpen: true, onClick: async () => {
        const out = sh.body.querySelector('#codecOutput')?.value || '';
        if (!out) { toast('暂时没有可复制的结果'); return false; }
        const ok = await copyText(out);
        toast(ok ? '已复制转换结果' : '复制失败', { type: ok ? 'success' : 'error', duration: 1200 });
        return false;
      } },
      { label: '插入编辑器', icon: 'auto_fix_high', variant: 'filled', onClick: () => {
        if (!requireEditorReady()) return;
        const outEl = sh.body.querySelector('#codecOutput');
        const out = outEl?.value || '';
        if (!out || outEl?.dataset.failed === '1') { toast('当前没有有效的转换结果'); return false; }
        editor.insertText(out);
        toast('已插入转换结果', { type: 'success', duration: 1200 });
        return true;
      } },
    ],
  });
  const modeEl = sh.body.querySelector('#codecMode');
  const inEl = sh.body.querySelector('#codecInput');
  const outEl = sh.body.querySelector('#codecOutput');
  let timer = 0;
  let seq = 0;
  const update = async () => {
    const my = ++seq;
    const mode = modeEl.value;
    const input = inEl.value;
    if (mode === 'b64enc' && !input) { outEl.value = ''; delete outEl.dataset.failed; return; }
    try {
      const out = await transformCodec(mode, input);
      if (my !== seq) return;
      outEl.value = out;
      delete outEl.dataset.failed;
    } catch (e) {
      if (my !== seq) return;
      outEl.value = `转换失败：${e?.message || e}`;
      outEl.dataset.failed = '1';
    }
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(update, 140); };
  modeEl.addEventListener('change', schedule);
  inEl.addEventListener('input', schedule);
  update();
}

/* ---- 行操作 ---- */
async function copyCurrentLine() {
  if (!requireEditorReady()) return;
  const text = editor.getCurrentLineText ? editor.getCurrentLineText() : '';
  const line = editor.getCurrentLineNumber ? editor.getCurrentLineNumber() : 1;
  const ok = await copyText(text);
  toast(ok ? `已复制第 ${line} 行` : '复制失败', { type: ok ? 'success' : 'error', duration: 1200 });
}

function openPasteLineFallbackSheet() {
  const sh = openSheet({
    title: '粘贴行',
    subtitle: '无法读取剪贴板时，可在此粘贴要插入的内容',
    content: `<div class="symbol-sheet">
      <div>
        <label class="tool-field-label" for="pasteLineText">要插入的行内容</label>
        <textarea class="codec-textarea" id="pasteLineText" spellcheck="false" placeholder="粘贴/输入文本，将作为新行插入到当前行下方"></textarea>
      </div>
      <p class="tool-hint">支持多行文本；插入后不会覆盖当前行。</p>
    </div>`,
    actions: [
      { label: '取消', icon: 'close', onClick: () => {} },
      { label: '插入下方', icon: 'arrow_downward', variant: 'filled', onClick: () => {
        if (!requireEditorReady()) return;
        const text = sh.body.querySelector('#pasteLineText')?.value || '';
        if (!text.trim()) { toast('请输入要插入的内容'); return false; }
        const ok = editor.insertLineBelow ? editor.insertLineBelow(text) : false;
        if (!ok) { toast('粘贴失败'); return false; }
        toast('已在当前行下方粘贴', { type: 'success', duration: 1200 });
        return true;
      } },
    ],
  });
  setTimeout(() => sh.body.querySelector('#pasteLineText')?.focus(), 80);
}

async function readClipboardText() {
  // Android WebView 中 navigator.clipboard.readText 常因权限/焦点限制失效，优先走原生宿主剪贴板
  if (Host.native) {
    try {
      const res = await Host.clipboard.read();
      if (res && typeof res.text === 'string') return res.text;
    } catch { /* fall through */ }
  }
  try {
    if (navigator.clipboard?.readText) return await navigator.clipboard.readText();
  } catch { /* fall through */ }
  return '';
}

async function pasteLineBelow() {
  if (!requireEditorReady()) return;
  const text = await readClipboardText();
  if (!text) { openPasteLineFallbackSheet(); return; }
  if (!requireEditorReady()) return;
  const ok = editor.insertLineBelow ? editor.insertLineBelow(text) : false;
  if (ok) toast('已在当前行下方粘贴', { type: 'success', duration: 1200 });
  else toast('剪贴板没有可粘贴的内容');
}

function deleteCurrentLines() {
  if (!requireEditorReady()) return;
  const ok = editor.deleteSelectedLines ? editor.deleteSelectedLines() : false;
  if (ok) toast('已删除当前行', { type: 'success', duration: 1200 });
  else toast('删除行失败');
}

function clearCurrentLines() {
  if (!requireEditorReady()) return;
  const ok = editor.clearSelectedLines ? editor.clearSelectedLines() : false;
  if (ok) toast('已清空当前行内容', { type: 'success', duration: 1200 });
  else toast('清空行失败');
}

/* ---------------------- LSP：诊断计数 / 问题清单 ---------------------- */

let _lspChipTimer = 0;

/** 诊断变化很频繁，合并成一次重绘 */
function refreshProblemsChip() {
  if (_lspChipTimer) return;
  _lspChipTimer = setTimeout(() => { _lspChipTimer = 0; paintProblemsChip(); }, 260);
}

function paintProblemsChip() {
  const chip = $('lspChip');
  if (!chip) return;
  if (!editorReady || !state.project) { chip.hidden = true; return; }
  const res = lspProblems(state.project);
  try { pluginHost?.dispatchHooks?.('lspProblems', { errors: res.errors, warnings: res.warnings, items: res.items }); } catch { /* */ }
  const total = res.errors + res.warnings;
  if (!total) { chip.hidden = true; return; }
  chip.hidden = false;
  chip.classList.toggle('has-warn', res.errors === 0);
  chip.innerHTML = `${icon(res.errors ? 'error' : 'warning')}<span>${total}</span>`;
  const label = `问题：${res.errors} 个错误，${res.warnings} 个警告`;
  chip.title = label;
  chip.setAttribute('aria-label', label);
}

function lspLangLabel() {
  const names = { html: 'HTML', css: 'CSS', ts: 'JS/TS', json: 'JSON', php: 'PHP' };
  const list = lspActiveModes().map((m) => names[m]).filter(Boolean);
  return list.length ? list.join(' · ') : '加载中…';
}

function openProblemsSheet() {
  if (!state.project) { toast('请先打开一个项目'); return; }
  const res = lspProblems(state.project);
  const head = `<div class="prob-head">
      <span class="prob-pill ${res.errors ? '' : 'zero'}">${icon('error')}${res.errors} 错误</span>
      <span class="prob-pill warn">${icon('warning')}${res.warnings} 警告</span>
      <span class="flex-spacer"></span>
      <span>语言服务：${esc(lspLangLabel())}</span>
    </div>`;
  if (!res.items.length) {
    openSheet({
      title: '问题',
      subtitle: 'HTML · CSS · JavaScript · PHP 本地语言服务',
      content: `${head}<div class="prob-empty">${icon('task_alt')}<div>没有发现语法或类型问题</div>
        <div style="font-size:12px;opacity:.8">补全、悬停、诊断、格式化均在本地 worker 里完成，离线可用</div></div>`,
    });
    return;
  }
  const items = res.items.map((it, i) => `
    <button class="prob-item" data-i="${i}">
      <span class="prob-ic ${it.severity === 'warning' ? 'warn' : ''}">${icon(it.severity === 'warning' ? 'warning' : 'error')}</span>
      <span class="prob-msg">${esc(it.message)}<span class="prob-path">${esc(it.path)}:${it.line}:${it.column}</span></span>
      <span class="prob-loc">${esc(it.path.split('/').pop())}:${it.line}</span>
    </button>`).join('');
  const sh = openSheet({
    title: '问题',
    subtitle: `${res.errors + res.warnings} 条 · 点一项直接跳过去`,
    content: `${head}<div class="prob-list">${items}</div>`,
  });
  sh.el.querySelectorAll('.prob-item').forEach((btn) => btn.addEventListener('click', () => {
    const it = res.items[Number(btn.dataset.i)];
    sh.close();
    if (!it || !state.project || state.project.files[it.path] === undefined) return;
    if (state.activeFile !== it.path) setActiveFile(it.path);
    if (state.view !== 'code') navigate('code');
    setTimeout(() => editor?.reveal(it.line, it.column), 180);
  }));
}

function isSplitActive() {
  if (!window.matchMedia('(pointer: fine)').matches) return false;
  return state.view === 'code' && !!state.settings.splitPreview && window.innerWidth >= 1000 && !!state.project;
}

function applySplit() {
  const active = isSplitActive();
  $('codeBody')?.classList.toggle('split', active);
  if (active) {
    refreshSplitPreview();
    setTimeout(() => editor?.layout(), 60);
  }
}

function toggleSplit() {
  if (!window.matchMedia('(pointer: fine)').matches) { toast('平板/手机端不提供分屏预览，可用「预览」页或多端适配'); return; }
  if (window.innerWidth < 1000) { toast('分屏预览在宽屏（≥1000px）下可用'); return; }
  state.settings.splitPreview = !state.settings.splitPreview;
  saveSettings(state.settings);
  applySplit();
  renderCodeToolbar();
}

/* ==========================================================================
   Preview view + split preview + console
   ========================================================================== */

function currentTransforms() {
  return pluginHost ? pluginHost.getTransforms() : [];
}

/** PHP runtime feedback → preview console (auto-injected runtime, fatal errors, warnings). */
function consolePhpInfo(info, { quiet = false } = {}) {
  if (!info) return;
  if (info.error) { if (!quiet) addConsoleLine('error', `[PHP] ${info.error}`); return; }
  if (!info.usedRuntime) return;
  if (!quiet) addConsoleLine('sys', `PHP 8.4 运行时自动注入 · 执行 ${info.path}（${info.method}）`);
  if (info.exitCode) {
    addConsoleLine('error', `[PHP] ${info.path} 退出码 ${info.exitCode}${info.errors ? ` · ${String(info.errors).slice(0, 500)}` : ''}`);
  } else if (info.errors) {
    addConsoleLine('warn', `[PHP] ${String(info.errors).slice(0, 500)}`);
  }
}

function portPreviewActive() {
  return !!(state.portPreview && state.project && state.portPreview.projectId === state.project.id);
}

async function startPortPreview() {
  const p = state.project;
  if (!p) return;
  const port = clampPort(p.port);
  if (!Host.native) {
    toast('端口预览需要 Android 原生外壳：在终端启动本地服务（如 php -S / python -m http.server）后转发端口', { type: 'error' });
    return;
  }
  try {
    await stopPortPreview({ silent: true });
    const res = await Host.port.forward(port);
    const url = (res && res.url) || `https://webneo.local/__port/${res && res.localPort}/`;
    state.portPreview = { projectId: p.id, url, forwardId: res && res.id, port, localPort: res && res.localPort };
    if (state.view !== 'preview') navigate('preview');
    else refreshPreview({ silent: true });
    if (isSplitActive()) applySplit();
    toast(`端口预览已开启：127.0.0.1:${port}`, { type: 'success' });
  } catch (e) {
    toast(`端口转发失败：${(e && e.message) || e}`, { type: 'error' });
  }
}

async function stopPortPreview({ silent = false } = {}) {
  const cur = state.portPreview;
  if (!cur) return;
  state.portPreview = null;
  if (cur.forwardId !== undefined && cur.forwardId !== null && Host.native) {
    try { await Host.port.remove(cur.forwardId); } catch { /* already gone */ }
  }
  if (!silent) {
    refreshPreview({ silent: true });
    if (isSplitActive()) refreshSplitPreview();
    toast('已退出端口预览', { duration: 1200 });
  }
}

/* ------------------------------ 预览加载页（Web / PHP 统一） ------------------------------ */

const previewLoadingState = {
  preview: { token: 0, showTimer: 0, hideTimer: 0, shownAt: 0 },
  split: { token: 0, showTimer: 0, hideTimer: 0, shownAt: 0 },
};

function previewLoaderEl(host) {
  return host === 'split' ? $('splitPreviewLoading') : $('previewLoading');
}

/** 显示统一的 MD3 加载圈 +「加载中」；短暂加载不闪烁，由 PreviewHost 的 load / ready 事件关闭。 */
function showPreviewLoading(host) {
  const el = previewLoaderEl(host);
  if (!el) return;
  const st = previewLoadingState[host];
  st.token += 1;
  const token = st.token;
  clearTimeout(st.showTimer);
  clearTimeout(st.hideTimer);
  st.hideTimer = 0;
  if (!el.hidden) return;
  st.shownAt = 0;
  st.showTimer = setTimeout(() => {
    if (st.token !== token) return;
    el.hidden = false;
    st.shownAt = performance.now();
  }, 90);
}

function hidePreviewLoading(host, { delay = 0, immediate = false } = {}) {
  const el = previewLoaderEl(host);
  if (!el) return;
  const st = previewLoadingState[host];
  clearTimeout(st.showTimer);
  if (immediate) {
    clearTimeout(st.hideTimer);
    st.hideTimer = 0;
    st.shownAt = 0;
    el.hidden = true;
    return;
  }
  if (el.hidden) { st.shownAt = 0; return; }
  const token = st.token;
  const elapsed = performance.now() - (st.shownAt || 0);
  const wait = Math.max(delay, 220 - elapsed);
  clearTimeout(st.hideTimer);
  st.hideTimer = setTimeout(() => {
    if (st.token !== token) return;
    el.hidden = true;
    st.shownAt = 0;
  }, Math.max(0, wait));
}

/** 当前 Monaco 打开的文件若是 HTML / PHP，就作为本次运行目标；否则回退到项目入口。 */
function isPreviewablePage(path) {
  return /\.(html?|php)$/i.test(String(path || ''));
}

function effectivePreviewPath(project = state.project) {
  if (!project) return '';
  const files = project.files || {};
  const active = state.activeFile;
  if (active && isPreviewablePage(active) && files[active] !== undefined) return active;
  if (project.entry && isPreviewablePage(project.entry) && files[project.entry] !== undefined) return project.entry;
  return previewEntryFor(project);
}

function refreshPreview({ silent = false } = {}) {
  if (!previewHost) return;
  if (!state.project) {
    hidePreviewLoading('preview', { immediate: true });
    $('previewFrame').srcdoc = emptyPreviewHtml();
    return;
  }
  if (portPreviewActive()) {
    previewHost.loadUrl(`${state.portPreview.url}?__wn=${Date.now()}`);
    return;
  }
  const path = effectivePreviewPath(state.project);
  state.previewPath = path;
  consoleLogs = [];
  renderConsole();
  if (projectHasPhp(state.project) && !phpPreviewTarget(state.project, { htmlPath: path })) {
    const list = phpFiles(state.project);
    addConsoleLine('sys', `检测到 ${list.length} 个 PHP 文件（${list.slice(0, 4).join('、')}${list.length > 4 ? '…' : ''}）· 打开 .php 文件后点击运行即可执行，或长按 .php 文件「设为预览入口」`);
  }
  pluginHost?.dispatchHooks('preview', { project: state.project, mode: 'preview' });
  Promise.resolve(previewHost.render(state.project, {
    mode: 'preview', htmlPath: path, transforms: currentTransforms(),
    onPhpInfo: (info) => consolePhpInfo(info),
  })).catch((e) => { hidePreviewLoading('preview', { immediate: true }); console.warn('[WebNeo] preview render failed', e); });
  if (isFitOpen()) renderFitPreview();
  if (!silent) { /* console 'sys' line is appended on ready */ }
}

function refreshSplitPreview() {
  if (!splitHost) return;
  if (!state.project) { hidePreviewLoading('split', { immediate: true }); return; }
  if (portPreviewActive()) {
    splitHost.loadUrl(state.portPreview.url);
    return;
  }
  const path = effectivePreviewPath(state.project);
  const note = $('splitNote');
  if (note) note.textContent = path;
  Promise.resolve(splitHost.render(state.project, {
    mode: 'preview', htmlPath: path, transforms: currentTransforms(),
    onPhpInfo: (info) => consolePhpInfo(info, { quiet: true }),
  })).catch((e) => { hidePreviewLoading('split', { immediate: true }); console.warn('[WebNeo] split preview failed', e); });
}

const schedulePreviewSync = debounce(() => {
  if (!state.project) return;
  if (state.view === 'preview' && state.settings.autoRefresh) refreshPreview({ silent: true });
  else if (isSplitActive() && state.settings.autoRefresh) refreshSplitPreview();
}, 480);

function refreshAfterExternalChange() {
  if (!state.project) return;
  if (state.view === 'preview') refreshPreview({ silent: true });
  if (isSplitActive()) refreshSplitPreview();
}

/* ------------------------------ 可视化预览卡尺 ------------------------------ */

const rulerState = { open: false, down: false, start: null, cur: null, hover: null, pointerId: null };

function openVisualRuler() {
  const layer = $('visualRuler');
  if (!layer) return;
  rulerState.open = true;
  rulerState.down = false;
  rulerState.start = null;
  rulerState.cur = null;
  rulerState.hover = null;
  layer.hidden = false;
  requestAnimationFrame(() => drawVisualRuler());
}

function closeVisualRuler() {
  const layer = $('visualRuler');
  rulerState.open = false;
  rulerState.down = false;
  rulerState.start = null;
  rulerState.cur = null;
  rulerState.hover = null;
  if (layer) layer.hidden = true;
}

function toggleVisualRuler() {
  if (rulerState.open) closeVisualRuler(); else openVisualRuler();
}

function rulerPoint(e) {
  const c = $('rulerCanvas');
  const r = c.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(r.width, e.clientX - r.left)),
    y: Math.max(0, Math.min(r.height, e.clientY - r.top)),
  };
}

/** 绘制顶部 / 左侧像素标尺、十字辅助线与拖动测量的矩形（可视化编辑舞台）。 */
function drawVisualRuler() {
  const layer = $('visualRuler');
  const canvas = $('rulerCanvas');
  if (!layer || !canvas || layer.hidden) return;
  const r = layer.getBoundingClientRect();
  const W = Math.max(1, r.width), H = Math.max(1, r.height);
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  canvas.style.width = W + 'px';
  canvas.style.height = H + 'px';
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const TOP = 24, LEFT = 30;
  // 半透明遮罩底
  ctx.fillStyle = 'rgba(8, 16, 30, 0.10)';
  ctx.fillRect(LEFT, TOP, Math.max(0, W - LEFT), Math.max(0, H - TOP));

  // 标尺底色
  ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
  ctx.fillRect(0, 0, W, TOP);
  ctx.fillRect(0, 0, LEFT, H);
  ctx.fillStyle = 'rgba(30, 143, 255, 0.95)';
  ctx.fillRect(0, 0, LEFT, TOP);

  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.lineWidth = 1;
  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  // 顶部标尺刻度与数字
  for (let x = 0; x <= W; x += 10) {
    const major = x % 100 === 0, half = x % 50 === 0;
    const len = major ? 10 : half ? 7 : 4;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, TOP);
    ctx.lineTo(x + 0.5, TOP - len);
    ctx.stroke();
    if (major && x > 0) ctx.fillText(String(x), x + 3, 8);
  }
  // 左侧标尺刻度与数字（旋转 90° 竖排）
  for (let y = 0; y <= H; y += 10) {
    const major = y % 100 === 0, half = y % 50 === 0;
    const len = major ? 10 : half ? 7 : 4;
    ctx.beginPath();
    ctx.moveTo(LEFT, y + 0.5);
    ctx.lineTo(LEFT - len, y + 0.5);
    ctx.stroke();
    if (major && y > 0) {
      ctx.save();
      ctx.translate(9, y + 3);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(String(y), 0, 0);
      ctx.restore();
    }
  }
  // 标尺分隔线
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.beginPath();
  ctx.moveTo(0, TOP + 0.5); ctx.lineTo(W, TOP + 0.5);
  ctx.moveTo(LEFT + 0.5, 0); ctx.lineTo(LEFT + 0.5, H);
  ctx.stroke();

  const p = rulerState.down ? rulerState.cur : rulerState.hover;
  if (p) {
    // 十字辅助线 + 标尺高亮标记
    ctx.strokeStyle = 'rgba(30, 143, 255, 0.85)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(LEFT, p.y + 0.5); ctx.lineTo(W, p.y + 0.5);
    ctx.moveTo(p.x + 0.5, TOP); ctx.lineTo(p.x + 0.5, H);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = 'rgba(30, 143, 255, 0.22)';
    ctx.fillRect(p.x - 14, 0, 28, TOP);
    ctx.fillRect(0, p.y - 14, LEFT, 28);
    ctx.fillStyle = '#1E8FFF';
    ctx.fillRect(p.x - 1, 0, 2, TOP);
    ctx.fillRect(0, p.y - 1, LEFT, 2);

    // 左上角实时坐标
    ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.fillRect(0, 0, LEFT, TOP);
    ctx.fillStyle = '#fff';
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`${Math.round(p.x)}`, LEFT / 2 - 4, TOP / 2);
    ctx.save();
    ctx.translate(9, 6);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(`${Math.round(p.y)}`, 0, 0);
    ctx.restore();
  }

  // 拖动测量矩形
  if (rulerState.start && rulerState.cur) {
    const x0 = Math.min(rulerState.start.x, rulerState.cur.x);
    const y0 = Math.min(rulerState.start.y, rulerState.cur.y);
    const w = Math.abs(rulerState.cur.x - rulerState.start.x);
    const h = Math.abs(rulerState.cur.y - rulerState.start.y);
    if (w >= 1 || h >= 1) {
      ctx.fillStyle = 'rgba(30, 143, 255, 0.16)';
      ctx.fillRect(x0, y0, w, h);
      ctx.strokeStyle = '#1E8FFF';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x0 + 0.75, y0 + 0.75, Math.max(0, w - 1.5), Math.max(0, h - 1.5));
      // 尺寸角点
      ctx.fillStyle = '#1E8FFF';
      [[x0, y0], [x0 + w, y0], [x0, y0 + h], [x0 + w, y0 + h]].forEach(([cx, cy]) => {
        ctx.fillRect(cx - 3, cy - 3, 6, 6);
      });
      // 尺寸标签
      const label = `${Math.round(w)} × ${Math.round(h)} px`;
      ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      const tw = ctx.measureText(label).width;
      const bw = tw + 16, bh = 24;
      let lx = x0 + w / 2 - bw / 2;
      let ly = y0 - bh - 8;
      lx = Math.max(LEFT + 4, Math.min(W - bw - 4, lx));
      if (ly < TOP + 4) ly = Math.min(H - bh - 4, y0 + h + 8);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(lx, ly, bw, bh, 8) : ctx.rect(lx, ly, bw, bh);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.fillText(label, lx + bw / 2, ly + bh / 2 + 0.5);
    }
  }
}

function initVisualRuler() {
  const canvas = $('rulerCanvas');
  if (!canvas) return;
  $('rulerExit')?.addEventListener('click', (e) => { e.stopPropagation(); closeVisualRuler(); });
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    rulerState.down = true;
    rulerState.pointerId = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* */ }
    const p = rulerPoint(e);
    rulerState.start = p;
    rulerState.cur = p;
    rulerState.hover = p;
    drawVisualRuler();
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = rulerPoint(e);
    rulerState.hover = p;
    if (rulerState.down) rulerState.cur = p;
    drawVisualRuler();
  });
  const endDrag = (e) => {
    if (!rulerState.down) return;
    rulerState.down = false;
    try { if (rulerState.pointerId != null) canvas.releasePointerCapture(rulerState.pointerId); } catch { /* */ }
    rulerState.pointerId = null;
    if (rulerState.start && rulerState.cur) {
      const d = Math.hypot(rulerState.cur.x - rulerState.start.x, rulerState.cur.y - rulerState.start.y);
      if (d < 3) { rulerState.start = null; rulerState.cur = null; }
    }
    if (e && e.pointerType) rulerState.hover = rulerPoint(e);
    drawVisualRuler();
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => {
    if (rulerState.down) return;
    rulerState.hover = null;
    drawVisualRuler();
  });
}

/* ------------------------------ 预览菜单 ------------------------------ */

/** 可视化编辑 · 更多菜单：AI 助手 / 刷新预览 / 预览卡尺 / 主动打开对象调整台 */
function openVisualMoreSheet() {
  if (!state.project) { toast('请先打开一个项目'); return; }
  const rulerOn = rulerState.open;
  actionSheet('更多', [
    { icon: 'wand_stars', label: 'Neo Assistant', desc: '让 Neo Assistant 按你的描述修改当前页面', onClick: () => ai.toggle() },
    { icon: 'refresh', label: '刷新预览', desc: '重新载入页面，丢弃未保存的临时改动', onClick: () => visual?.render() },
    {
      icon: 'aspect_ratio',
      label: rulerOn ? '关闭预览卡尺' : '预览卡尺',
      desc: rulerOn ? '退出标尺测量，回到页面元素选择' : '拖动测量页面元素的像素尺寸与间距',
      onClick: () => {
        if (rulerOn) { closeVisualRuler(); return; }
        setTimeout(() => openVisualRuler(), 240);
      },
    },
    { icon: 'tune', label: '打开对象调整台', desc: '手动打开样式 / 内容 / 属性 / 组件面板', onClick: () => visual?.openPanel() },
  ]);
}

function openPreviewMenu() {
  const total = consoleLogs.filter((l) => !l.sys).length;
  const errs = consoleLogs.filter((l) => l.level === 'error').length;
  const p = state.project;
  const items = [
    {
      icon: 'terminal',
      label: '查看控制台',
      desc: total ? `${total} 条输出${errs ? ` · ${errs} 个错误` : ''}` : '查看 console 输出与页面报错',
      onClick: () => togglePreviewConsole(true),
    },
    {
      icon: 'cleaning_services',
      label: '清除缓存',
      desc: '清空控制台与预览缓存并重新加载',
      onClick: () => { clearPreviewCache(); },
    },
    {
      icon: 'devices',
      label: '多端适配效果',
      desc: '手机 / 平板 / 电脑 带边框预览，电脑自动切换 UA',
      onClick: () => openFitModal(fitState.device || 'phone'),
    },
  ];
  if (p && portPreviewActive()) {
    items.push({
      icon: 'exit_to_app',
      label: '退出端口预览',
      desc: `当前显示 127.0.0.1:${state.portPreview.port} · 点此回到项目文件预览`,
      onClick: () => stopPortPreview(),
    });
  } else if (p) {
    items.push({
      icon: 'link',
      label: '端口预览',
      desc: `转发本机 127.0.0.1:${clampPort(p.port)} 并在预览区打开（先在终端启动本地服务）`,
      onClick: () => startPortPreview(),
    });
  }
  if (p && projectHasPhp(p)) {
    const eff = previewEntryFor(p);
    const isPhpEntry = /\.php$/i.test(eff || '');
    items.push({
      icon: 'data_object',
      label: 'PHP 运行时',
      desc: isPhpEntry
        ? `已自动注入 PHP 8.4 · 入口 ${eff} · 点此打开项目设置`
        : `检测到 ${phpFiles(p).length} 个 PHP 文件 · 打开 .php 文件后点击运行即可执行 · 点此打开项目设置`,
      onClick: () => openProjectSettings(p.id),
    });
  }
  actionSheet('预览菜单', items);
}

/* ------------------------------ 项目设置（端口 / PHP 运行时） ------------------------------ */

function openProjectSettings(id) {
  const p = state.projects.find((x) => x.id === id);
  if (!p) return;
  const phps = phpFiles(p);
  const hasPhp = phps.length > 0;
  const curPort = clampPort(p.port);
  const effEntry = previewEntryFor(p);
  const isPhpEntry = /\.php$/i.test(effEntry || '');
  const phpLine = hasPhp
    ? `已检测到 ${phps.length} 个 PHP 文件（${phps.slice(0, 4).join('、')}${phps.length > 4 ? '…' : ''}）· 预览时自动注入内置 PHP 8.4 运行时${isPhpEntry ? ` · 当前入口 ${effEntry}` : '；打开 .php 文件后点击运行即可执行，或把 .php 文件设为预览入口'}`
    : '未检测到 .php 文件 · 在项目中新建或导入 .php 文件后会自动启用内置 PHP 8.4 运行时（纯 Web 与 WebApp 项目均支持）';
  const sh = openSheet({
    title: '项目设置',
    subtitle: p.name,
    content: `
      <div class="dlg-field">
        <label class="dlg-label" for="psPort">项目端口</label>
        <input class="inp dlg-input" id="psPort" type="number" inputmode="numeric" min="1" max="65535" value="${curPort}" placeholder="8080" autocomplete="off">
        <p class="dlg-hint">用于「预览菜单 → 端口预览」：在终端启动监听此端口的本地服务（如 php -S 127.0.0.1:${curPort}、python3 -m http.server ${curPort}），预览页会经原生宿主转发并打开 127.0.0.1:${curPort}。</p>
        <p class="dlg-error" id="psErr" hidden></p>
      </div>
      <div class="dlg-field">
        <label class="dlg-label">PHP 运行时</label>
        <p class="dlg-hint">${esc(phpLine)}</p>
        <p class="dlg-hint">${typeof WebAssembly !== 'undefined' ? '环境检查：✓ 支持 WebAssembly，PHP 8.4（单线程 Asyncify 运行时，无需跨源隔离）可直接运行' : '环境检查：当前环境不支持 WebAssembly，无法运行 PHP 运行时'}</p>
      </div>`,
    actions: [
      { label: '取消', value: null },
      {
        label: '保存', primary: true,
        onClick: async () => {
          const input = sh.el.querySelector('#psPort');
          const err = sh.el.querySelector('#psErr');
          const raw = Number(String(input?.value ?? '').trim());
          if (!Number.isInteger(raw) || raw < 1 || raw > 65535) {
            if (err) { err.textContent = '端口必须是 1–65535 之间的整数'; err.hidden = false; }
            return false;
          }
          p.port = raw;
          await saveProject(p);
          if (state.project?.id === p.id) {
            state.project.port = raw;
            if (state.portPreview) await stopPortPreview({ silent: true });
          }
          toast(`项目端口已设为 ${raw}`, { type: 'success' });
          return true;
        },
      },
    ],
  });
  return sh;
}

function togglePreviewConsole(force) {
  const panel = $('consolePanel');
  if (!panel) return;
  const open = typeof force === 'boolean' ? force : !panel.classList.contains('open');
  panel.classList.toggle('open', open);
  if (open) {
    renderConsole();
    const list = $('consoleList');
    if (list) list.scrollTop = list.scrollHeight;
  }
  requestAnimationFrame(() => { if (isFitOpen()) layoutFitDevice(); });
}

async function clearPreviewCache() {
  consoleLogs = [];
  renderConsole();
  let cleared = 0;
  try { cleared += sessionStorage.length; sessionStorage.clear(); } catch { /* */ }
  try {
    if (window.caches) {
      const keys = await caches.keys();
      for (const k of keys) {
        if (/webneo-preview/i.test(k)) { await caches.delete(k); cleared += 1; }
      }
    }
  } catch { /* */ }
  // 先清空 iframe 再重建，丢掉页面里的运行状态（不触碰 localStorage，避免抹掉项目/设置）
  try { if ($('previewFrame')) $('previewFrame').srcdoc = ''; } catch { /* */ }
  try { if (isFitOpen() && $('fitFrame')) $('fitFrame').srcdoc = ''; } catch { /* */ }
  refreshPreview({ silent: true });
  toast('已清除预览缓存并重新加载', { icon: 'cleaning_services', duration: 1600 });
}

/* ------------------------------ 多端适配效果（弹层） ------------------------------ */

const fitState = { device: 'phone' };
let fitHost = null;

function isFitOpen() {
  return !!$('fitModal')?.classList.contains('open');
}

function syncFitSeg() {
  // WebApp（要编译成 APK）没有桌面形态，列表里不提供「电脑」适配
  const allowDesktop = !isWebAppProject(state.project);
  const deskBtn = document.querySelector('#fitSeg [data-fit-device="desktop"]');
  if (deskBtn) {
    deskBtn.style.display = allowDesktop ? '' : 'none';
    deskBtn.setAttribute('aria-hidden', allowDesktop ? 'false' : 'true');
  }
  if (!allowDesktop && fitState.device === 'desktop') fitState.device = 'phone';
  document.querySelectorAll('#fitSeg [data-fit-device]').forEach((b) => {
    const on = b.dataset.fitDevice === fitState.device;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
}

function layoutFitDevice() {
  const stage = $('fitStage');
  const dev = $('fitDevice');
  const frame = $('fitFrame');
  if (!stage || !dev || !frame || !stage.clientWidth) return;
  const cfg = DEVICE_PROFILES[fitState.device] || DEVICE_PROFILES.phone;
  dev.dataset.device = cfg.key;
  frame.style.width = `${cfg.w}px`;
  frame.style.height = `${cfg.h}px`;
  dev.style.transform = 'none';
  const ow = dev.offsetWidth || cfg.w;
  const oh = dev.offsetHeight || cfg.h;
  const pad = 18;
  const scale = Math.min(1, (stage.clientWidth - pad * 2) / ow, (stage.clientHeight - pad * 2) / oh);
  dev.style.transform = `translate(-50%, -50%) scale(${Math.max(0.05, scale)})`;
  const sizeEl = $('fitSize');
  if (sizeEl) sizeEl.textContent = `${cfg.w} × ${cfg.h} · ${Math.round(scale * 100)}%`;
  const modeEl = $('fitMode');
  if (modeEl) {
    modeEl.textContent = cfg.modeLabel;
    modeEl.classList.toggle('is-desktop', cfg.key === 'desktop');
  }
}

function renderFitPreview() {
  const frame = $('fitFrame');
  if (!frame || !fitHost) return;
  if (!state.project) { frame.srcdoc = emptyPreviewHtml(); return; }
  const cfg = DEVICE_PROFILES[fitState.device] || DEVICE_PROFILES.phone;
  fitHost.render(state.project, {
    mode: 'preview',
    htmlPath: effectivePreviewPath(state.project),
    transforms: currentTransforms(),
    device: cfg.key,
    onPhpInfo: (info) => consolePhpInfo(info, { quiet: true }),
  });
}

function openFitModal(device = 'phone') {
  const modal = $('fitModal');
  if (!modal) return;
  fitState.device = DEVICE_PROFILES[device] ? device : 'phone';
  syncFitSeg();
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  renderFitPreview();
  requestAnimationFrame(() => { layoutFitDevice(); requestAnimationFrame(layoutFitDevice); });
}

function closeFitModal() {
  const modal = $('fitModal');
  if (!modal || !modal.classList.contains('open')) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  try { if ($('fitFrame')) $('fitFrame').srcdoc = ''; } catch { /* */ }
}

function initFitModal() {
  const frame = $('fitFrame');
  if (!frame) return;
  fitHost = new PreviewHost(frame, {
    name: 'fit',
    onConsole: (level, text) => addConsoleLine(level, text),
    onExternalLink: (url) => openExternalUrl(url),
  });
  $('fitClose').innerHTML = icon('close');
  $('fitClose').addEventListener('click', closeFitModal);
  document.querySelectorAll('#fitSeg [data-fit-device]').forEach((b) => b.addEventListener('click', () => {
    const next = b.dataset.fitDevice;
    if (!DEVICE_PROFILES[next] || fitState.device === next) return;
    fitState.device = next;
    syncFitSeg();
    renderFitPreview();
    layoutFitDevice();
  }));
  $('fitStage').addEventListener('click', (e) => { if (e.target === $('fitStage')) closeFitModal(); });
  syncFitSeg();
}

function addConsoleLine(level, text, { sys = false } = {}) {
  consoleLogs.push({ level, text, ts: Date.now(), sys });
  if (consoleLogs.length > 300) consoleLogs.shift();
  appendConsoleLine(consoleLogs[consoleLogs.length - 1]);
  updateConsoleBadge();
}

function consoleMark(level) {
  return ({ log: '›', info: 'ℹ', warn: '⚠', error: '✕', sys: '•' })[level] || '›';
}

function appendConsoleLine(entry) {
  const list = $('consoleList');
  if (!list) return;
  list.querySelector('.console-empty')?.remove();
  const line = document.createElement('div');
  line.className = `console-line ${entry.sys ? 'sys' : entry.level}`;
  const time = new Date(entry.ts).toLocaleTimeString('zh-CN', { hour12: false });
  line.innerHTML = `<span class="cl-mark">${consoleMark(entry.sys ? 'sys' : entry.level)}</span><span class="cl-text">${esc(entry.text)}</span><span class="cl-time" style="margin-left:auto;opacity:.45;flex:none">${time}</span>`;
  list.appendChild(line);
  list.scrollTop = list.scrollHeight;
}

function renderConsole() {
  const list = $('consoleList');
  if (!list) return;
  list.innerHTML = '';
  if (!consoleLogs.length) {
    list.innerHTML = '<div class="console-empty">控制台暂无输出。console.log 与页面错误会显示在这里。</div>';
  } else {
    consoleLogs.forEach((e) => appendConsoleLine(e));
  }
  updateConsoleBadge();
}

function updateConsoleBadge() {
  const count = $('consoleCount');
  const errs = consoleLogs.filter((l) => l.level === 'error').length;
  const warns = consoleLogs.filter((l) => l.level === 'warn').length;
  const total = consoleLogs.filter((l) => !l.sys).length;
  document.querySelectorAll('[data-console-badge-host]').forEach((host) => {
    let badge = host.querySelector('.console-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'console-badge';
      host.appendChild(badge);
    }
    badge.hidden = total === 0;
    badge.textContent = String(total > 99 ? '99+' : total);
    badge.style.background = errs ? 'var(--md-sys-color-error)' : warns ? 'var(--md-sys-color-tertiary)' : 'var(--md-sys-color-primary)';
    badge.style.color = errs ? 'var(--md-sys-color-on-error)' : warns ? 'var(--md-sys-color-on-tertiary)' : 'var(--md-sys-color-on-primary)';
  });
  if (count) count.textContent = `${errs} 个错误 · ${warns} 个警告`;
}

/* ==========================================================================
   Visual editor bridge
   ========================================================================== */

function initVisual() {
  visual = new VisualEditor({
    els: {
      stage: $('visualStage'), wrap: $('visualDeviceWrap'), frame: $('visualFrame'),
      panel: $('visualPanel'), tabs: $('visualTabs'), body: $('visualPanelBody'),
      selTag: $('selTag'), selTitle: $('selTitle'), selActions: $('selActions'),
      crumb: $('visualCrumb'), hint: $('visualHint'), handle: $('visualHandle'),
      undoBtn: $('btnVisualUndo'), redoBtn: $('btnVisualRedo'), reloadBtn: $('btnVisualReload'),
      closeBtn: $('btnVisualClose'), undoExtras: [$('mVisUndo')].filter(Boolean), redoExtras: [$('mVisRedo')].filter(Boolean),
    },
    bridge: {
      getProject: () => state.project,
      getHtmlPath: () => effectivePreviewPath(state.project),
      getSourceHtml: () => state.project?.files?.[effectivePreviewPath(state.project)] ?? '',
      isPhpVisual: () => !!phpPreviewTarget(state.project, { htmlPath: effectivePreviewPath(state.project) }),
      applyPhpBody: (beforeHtml, afterHtml, opts = {}) => {
        if (!state.project) return { updated: null, rejected: [] };
        const res = patchPhpVisualFiles(state.project.files, beforeHtml, afterHtml);
        if (res.updated) {
          for (const [path, src] of Object.entries(res.updated)) {
            state.project.files[path] = src;
            if (editor && state.activeFile === path) {
              state._suppressEditorChange = true;
              try { editor.updateContent(path, src); } catch { /* */ }
              state._suppressEditorChange = false;
            }
          }
          markDirty();
          schedulePreviewSync();
          for (const path of Object.keys(res.updated)) {
            pluginHost?.dispatchHooks('visualCommit', { project: state.project, path });
          }
        }
        return res;
      },
      setHtml: (html, opts = {}) => {
        if (!state.project) return;
        const path = effectivePreviewPath(state.project);
        if (phpPreviewTarget(state.project, { htmlPath: path })) return; // PHP entries go through applyPhpBody (never overwrite PHP with rendered HTML)
        state.project.files[path] = html;
        if (editor && state.activeFile === path) {
          state._suppressEditorChange = true;
          try { editor.updateContent(path, html); } catch { /* */ }
          state._suppressEditorChange = false;
        }
        markDirty();
        schedulePreviewSync();
        pluginHost?.dispatchHooks('visualCommit', { project: state.project, path });
      },
      getDevice: () => state.device,
      toast,
    },
  });
}

/* ==========================================================================
   Code editor host init
   ========================================================================== */

function initEditorHost() {
  editor = new EditorHost($('monacoHost'), {
    onChange(path, value) {
      if (state._suppressEditorChange || !state.project) return;
      state.project.files[path] = value;
      state.dirtyFiles.add(path);
      markDirty();
      updateTabDirtyUI();
      schedulePreviewSync();
    },
    onCursor({ line, column }) {
      const el = $('stCursor');
      if (el) el.textContent = `行 ${line}, 列 ${column}`;
    },
    onSaveShortcut() {
      saveNow(true);
    },
  });
  window.__webneoEditor = editor;
  window.__webneoLSP = {
    ensure: (path) => ensureLspFor(path),
    project: () => ensureLspForProject(state.project),
    active: () => lspActiveModes(),
    problems: () => lspProblems(state.project),
    refresh: () => { paintProblemsChip(); return lspProblems(state.project); },
    open: () => openProblemsSheet(),
    interface: lspInterface,
  };
  editor.load().catch((e) => {
    console.error('Monaco load error', e);
    const t = $('editorLoadingText');
    if (t) t.textContent = '本地 Monaco 加载失败：请确认 vendor/monaco 资源完整，并通过 HTTP 服务访问。';
  });
}

/* ==========================================================================
   Package WebApp sheet
   ========================================================================== */

function openPackageSheet() {
  if (!state.project) { toast('请先打开一个项目'); return; }
  const p = state.project;
  const initialManifest = readWebappManifest(p.files);
  const isWebApp = p.appType === 'webapp' || !!initialManifest;
  const sourceDir = webSourceDirOf(p, initialManifest, isWebApp);
  const defaultWebEntry = isWebApp ? '' : findDefaultEntry(p.files, '', p.entry || '');
  const defaultPkg = initialManifest?.packageName || p.packageName || defaultPackageName(p.id);
  const defaultApp = initialManifest?.appName || p.appName || p.name;
  const defaultVer = initialManifest?.versionName || p.versionName || '1.0';
  const defaultCode = initialManifest?.versionCode || p.versionCode || 1;
  const defaultType = initialManifest?.projectType || 'APK';
  const defaultUrl = initialManifest?.websiteUrl || '';
  const defaultSrcDir = isWebApp ? (initialManifest ? (initialManifest.webSourcePath || '') : sourceDir) : '';
  const defaultEntryName = isWebApp
    ? (initialManifest ? (initialManifest.entryFileName || 'index.html') : String(p.entry || '').split('/').pop())
    : (defaultWebEntry || String(p.entry || '').split('/').pop() || 'index.html');
  const defaultEntryCandidate = defaultSrcDir ? `${defaultSrcDir}/${defaultEntryName}` : defaultEntryName;
  const defaultPackMode = initialManifest?.packagingMode || 'COMPILE';
  const defaultResMode = initialManifest?.resourceMode || 'BUNDLED_ASSETS';
  const defaultPerfMode = initialManifest?.startupPerformanceMode || 'BALANCED';
  const defaultMinSdk = initialManifest?.minSdk ?? p.minSdk ?? 24;
  const defaultTargetSdk = initialManifest?.targetSdk ?? p.targetSdk ?? 34;
  const defaultShort = initialManifest?.shortName || defaultApp.slice(0, 8);
  const defaultDesc = initialManifest?.description || p.description || '';
  const defaultTheme = initialManifest?.themeColor || state.settings.seedColor || DEFAULT_SEED;
  let iconChoice = initialManifest?.iconPath || p.iconPath || '';
  let splashChoice = initialManifest?.splashImagePath || '';
  const iconFiles = Object.keys(binariesOf(p)).filter((f) => binaryKind(f) === 'image');

  const sdkOptions = (from, to) => {
    const out = [];
    for (let v = from; v <= to; v++) out.push({ value: String(v), label: `API ${v}` });
    return out;
  };
  const selectOptions = (values, labels = {}) => values.map((v) => ({ value: v, label: labels[v] || v }));

  const content = document.createElement('div');
  content.innerHTML = `
    <div class="hint-box" style="margin-bottom:14px">${icon('info')}<span>当前表单会<b>先写入根目录 <code class="inline-code">WebappManifest.json</code></b>，再严格按清单内容编译 ${isWebApp ? 'WebApp' : '项目'}。</span></div>

    <div class="pkg-group">
      <div class="pkg-group-title">${icon('description')}基本信息</div>
      <div class="set-field"><label>应用名称（APK 桌面名称 / PWA name）</label><input class="inp" id="pkgName" maxlength="40" value="${esc(defaultApp)}" placeholder="例如：Aurora 极光笔记"></div>
      <div class="set-field"><label>软件包名（Application ID）</label><input class="inp" id="pkgId" maxlength="120" value="${esc(defaultPkg)}" placeholder="com.example.app" spellcheck="false"></div>
      <div class="set-field" style="display:flex;gap:10px">
        <div style="flex:1"><label>版本名称</label><input class="inp" id="pkgVer" maxlength="20" value="${esc(defaultVer)}" placeholder="1.0"></div>
        <div style="width:110px"><label>版本号</label><input class="inp" id="pkgCode" type="number" min="1" max="2100000000" value="${esc(String(defaultCode))}"></div>
      </div>
      <div class="set-field"><label>项目类型（projectType）</label>${md3SelectHtml({ id: 'pkgType', className: 'pkg-select', value: defaultType, options: selectOptions(['APK', 'PWA'], { APK: 'APK · Android 安装包', PWA: 'PWA · WebApp ZIP' }) })}</div>
      <div class="set-field"><label>网站地址（websiteUrl，ONLINE / REMOTE 必填）</label><input class="inp" id="pkgUrl" type="url" value="${esc(defaultUrl)}" placeholder="https://example.com/app/" spellcheck="false"></div>
    </div>

    <div class="pkg-group">
      <div class="pkg-group-title">${icon('image')}图标与启动图</div>
      <div class="pkg-icon-row">
        <img class="pkg-icon-prev" id="pkgIconPrev" alt="应用图标" src="${new URL('../icons/icon-192.png', import.meta.url).href}">
        <div class="pkg-icon-meta">
          <b id="pkgIconName">${esc(iconChoice || 'WebNeo 默认图标')}</b>
          <span>iconPath · ${iconChoice ? '来自工程文件' : '内置 WebNeo 图标（5 个密度）'}</span>
          <button type="button" class="btn btn-tonal btn-sm" id="pkgIconPick">${icon('image')}<span>选择图标</span></button>
        </div>
      </div>
      <div class="pkg-icon-row" style="margin-top:10px">
        <img class="pkg-icon-prev" id="pkgSplashPrev" alt="启动图" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='64' height='64'%3E%3Crect width='64' height='64' rx='14' fill='%23e8eefc'/%3E%3Ctext x='32' y='38' font-size='24' text-anchor='middle' fill='%237a869c'%3E—%3C/text%3E%3C/svg%3E">
        <div class="pkg-icon-meta">
          <b id="pkgSplashName">${esc(splashChoice || '未设置启动图')}</b>
          <span>splashImagePath · APK 原生启动图 / PWA 加载遮罩</span>
          <button type="button" class="btn btn-tonal btn-sm" id="pkgSplashPick">${icon('image')}<span>选择启动图</span></button>
        </div>
      </div>
      <input type="file" id="pkgSplashFile" accept="image/*" style="display:none">
    </div>

    <div class="pkg-group">
      <div class="pkg-group-title">${icon('folder_open')}源码与入口</div>
      <div class="set-field"><label>源码目录（webSourcePath）</label><input class="inp" id="pkgSrcDir" value="${esc(defaultSrcDir)}" placeholder="留空表示项目根目录" spellcheck="false" ${isWebApp ? '' : 'readonly'}></div>
      <div class="set-field"><label>入口文件（entryFileName）</label><input class="inp" id="pkgEntry" value="${esc(defaultEntryName)}" placeholder="index.html 或 about.php" spellcheck="false"></div>
      <p class="pkg-note">${isWebApp ? 'WebApp 按 webSourcePath + entryFileName 定位入口，不再强制 index.*。' : 'Web 项目不再强制 index.*，可填写项目内的任意 HTML / PHP 文件作为入口。'}</p>
    </div>

    <div class="pkg-group">
      <div class="pkg-group-title">${icon('deployed_code')}打包策略</div>
      <div class="set-field"><label>打包模式（packagingMode）</label>${md3SelectHtml({ id: 'pkgPackMode', className: 'pkg-select', value: defaultPackMode, options: selectOptions(['COMPILE', 'ONLINE'], { COMPILE: 'COMPILE · 本地编译', ONLINE: 'ONLINE · 启动加载 websiteUrl' }) })}</div>
      <div class="set-field"><label>资源模式（resourceMode）</label>${md3SelectHtml({ id: 'pkgResMode', className: 'pkg-select', value: defaultResMode, options: selectOptions(['BUNDLED_ASSETS', 'REMOTE'], { BUNDLED_ASSETS: 'BUNDLED_ASSETS · 内置资源', REMOTE: 'REMOTE · 远端资源（需 websiteUrl）' }) })}</div>
      <div class="set-field"><label>启动性能模式（startupPerformanceMode）</label>${md3SelectHtml({ id: 'pkgPerfMode', className: 'pkg-select', value: defaultPerfMode, options: selectOptions(['BALANCED', 'SPEED', 'SIZE'], { BALANCED: 'BALANCED · 均衡', SPEED: 'SPEED · 缓存优先 / 硬件加速', SIZE: 'SIZE · 剔除文档与源码映射' }) })}</div>
    </div>

    <div class="pkg-group">
      <div class="pkg-group-title">${icon('web')}PWA 展示</div>
      <div class="set-field"><label>PWA 短名称（shortName，最多 12 字）</label><input class="inp" id="pkgShort" maxlength="12" value="${esc(defaultShort)}"></div>
      <div class="set-field"><label>PWA 描述（description）</label><input class="inp" id="pkgDesc" maxlength="120" value="${esc(defaultDesc)}" placeholder="一句话介绍这个 WebApp"></div>
      <div class="set-field"><label>PWA 主题色（themeColor）</label>
        <div style="display:flex;gap:10px;align-items:center">
          <input type="color" id="pkgColor" value="${esc(defaultTheme)}" style="width:46px;height:40px;border:0;border-radius:12px;background:transparent;padding:0">
          <div class="swatches" style="padding:0">${['#1E8FFF', '#0A84FF', '#2563EB', '#0B57D0', '#0EA5E9', '#00696D', '#7C3AED', '#C2185B'].map((c) => `<button type="button" class="swatch" data-color="${c}" style="--sw:${c};width:30px;height:30px"></button>`).join('')}</div>
        </div>
      </div>
    </div>

    <div class="pkg-group">
      <div class="pkg-group-title">${icon('android')}Android SDK</div>
      <div class="set-field" style="display:flex;gap:10px">
        <div style="flex:1"><label>最低 SDK（minSdk）</label>${md3SelectHtml({ id: 'pkgMinSdk', className: 'pkg-select', value: String(defaultMinSdk), options: sdkOptions(24, 34) })}</div>
        <div style="flex:1"><label>目标 SDK（targetSdk）</label>${md3SelectHtml({ id: 'pkgTargetSdk', className: 'pkg-select', value: String(defaultTargetSdk), options: sdkOptions(24, 35) })}</div>
      </div>
    </div>

    <div class="pkg-group">
      <div class="pkg-group-title">${icon('fingerprint')}清单元信息</div>
      <p class="pkg-note">id：${esc(initialManifest?.id || '首次编译时生成')}<br>创建时间：${esc(initialManifest?.createDate || '首次编译时生成')}<br>最后修改：${esc(initialManifest?.lastModified ? formatDate(initialManifest.lastModified) : '—')}<br>生成器（generatedBy）：${esc(initialManifest?.generatedBy || 'WebNeo IDE')}</p>
    </div>

    <div class="hint-box" id="pkgSummary" style="background:color-mix(in srgb, var(--md-sys-color-surface-container-high) 60%, transparent)"></div>
    <div id="pkgResult"></div>`;

  let iconObjectUrl = '';
  let splashObjectUrl = '';
  const refreshIconPreview = () => {
    const host = content.querySelector('#pkgIconPrev');
    const nameEl = content.querySelector('#pkgIconName');
    if (iconObjectUrl) { URL.revokeObjectURL(iconObjectUrl); iconObjectUrl = ''; }
    if (!host) return;
    if (!iconChoice) {
      host.src = new URL('../icons/icon-192.png', import.meta.url).href;
      if (nameEl) nameEl.textContent = 'WebNeo 默认图标';
      return;
    }
    const blob = binaryBlob(iconChoice);
    if (!blob) { host.src = new URL('../icons/icon-192.png', import.meta.url).href; return; }
    iconObjectUrl = URL.createObjectURL(blob);
    host.src = iconObjectUrl;
    if (nameEl) nameEl.textContent = iconChoice;
  };
  const refreshSplashPreview = () => {
    const host = content.querySelector('#pkgSplashPrev');
    const nameEl = content.querySelector('#pkgSplashName');
    if (splashObjectUrl) { URL.revokeObjectURL(splashObjectUrl); splashObjectUrl = ''; }
    if (!host) return;
    if (!splashChoice) {
      host.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='64' height='64'%3E%3Crect width='64' height='64' rx='14' fill='%23e8eefc'/%3E%3Ctext x='32' y='38' font-size='24' text-anchor='middle' fill='%237a869c'%3E—%3C/text%3E%3C/svg%3E";
      if (nameEl) nameEl.textContent = '未设置启动图';
      return;
    }
    const blob = binaryBlob(splashChoice);
    if (!blob) { host.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='64' height='64'%3E%3Crect width='64' height='64' rx='14' fill='%23fdecec'/%3E%3Ctext x='32' y='38' font-size='24' text-anchor='middle' fill='%23b3261e'%3E!%3C/text%3E%3C/svg%3E"; if (nameEl) nameEl.textContent = splashChoice + '（不存在）'; return; }
    splashObjectUrl = URL.createObjectURL(blob);
    host.src = splashObjectUrl;
    if (nameEl) nameEl.textContent = splashChoice;
  };
  refreshIconPreview();
  refreshSplashPreview();

  const currentForm = () => ({
    name: content.querySelector('#pkgName').value.trim(),
    packageName: content.querySelector('#pkgId').value.trim(),
    versionName: (content.querySelector('#pkgVer').value || '').trim() || '1.0',
    versionCode: parseInt(content.querySelector('#pkgCode').value, 10) || 1,
    projectType: content.querySelector('#pkgType').value,
    websiteUrl: content.querySelector('#pkgUrl').value.trim(),
    webSourcePath: content.querySelector('#pkgSrcDir').value.trim().replace(/^\/+|\/+$/g, ''),
    entryFileName: content.querySelector('#pkgEntry').value.trim().replace(/^\/+/, '') || 'index.html',
    packagingMode: content.querySelector('#pkgPackMode').value,
    resourceMode: content.querySelector('#pkgResMode').value,
    startupPerformanceMode: content.querySelector('#pkgPerfMode').value,
    minSdk: parseInt(content.querySelector('#pkgMinSdk').value, 10) || 24,
    targetSdk: parseInt(content.querySelector('#pkgTargetSdk').value, 10) || 34,
    shortName: content.querySelector('#pkgShort').value.trim(),
    description: content.querySelector('#pkgDesc').value.trim(),
    themeColor: content.querySelector('#pkgColor').value || DEFAULT_SEED,
  });

  const syncSummary = () => {
    const v = currentForm();
    const entryFull = v.webSourcePath ? `${v.webSourcePath}/${v.entryFileName}` : v.entryFileName;
    const entryExists = state.project.files[entryFull] !== undefined;
    const el = content.querySelector('#pkgSummary');
    if (!el) return;
    el.innerHTML = `${icon('inventory_2')}<span>点击编译时会先写入 <code class="inline-code">WebappManifest.json</code>，再按清单编译。<br>目标：<b>${esc(v.projectType)}</b> · 源码目录：<code class="inline-code">${esc(v.webSourcePath || '（项目根目录）')}</code> · 入口：<code class="inline-code">${esc(entryFull)}</code>${entryExists ? '' : ' <span style="color:#b3261e">（文件不存在）</span>'}<br>打包模式：${esc(v.packagingMode)} · 资源模式：${esc(v.resourceMode)} · 启动性能：${esc(v.startupPerformanceMode)}${v.websiteUrl ? `<br>websiteUrl：<code class="inline-code">${esc(v.websiteUrl)}</code>` : ''}</span>`;
  };
  syncSummary();

  content.querySelector('#pkgIconPick')?.addEventListener('click', () => {
    const items = [
      { icon: 'android', label: 'WebNeo 默认图标', desc: '清空 iconPath', onClick: () => { iconChoice = ''; refreshIconPreview(); } },
      ...iconFiles.map((f) => ({ icon: 'image', label: f, desc: formatBytes(binariesOf(p)[f].size), onClick: () => { iconChoice = f; refreshIconPreview(); } })),
      { icon: 'upload', label: '上传图片到 icons/', desc: 'PNG / JPG / WebP，建议 512×512', onClick: () => { $('iconFile')?.click(); } },
    ];
    actionSheet('选择应用图标', items);
  });
  content.querySelector('#pkgSplashPick')?.addEventListener('click', () => {
    const items = [
      { icon: 'block', label: '不使用启动图', desc: '清空 splashImagePath', onClick: () => { splashChoice = ''; refreshSplashPreview(); } },
      ...iconFiles.map((f) => ({ icon: 'image', label: f, desc: formatBytes(binariesOf(p)[f].size), onClick: () => { splashChoice = f; refreshSplashPreview(); } })),
      { icon: 'upload', label: '上传启动图到 splash/', desc: 'PNG / JPG / WebP', onClick: () => { content.querySelector('#pkgSplashFile')?.click(); } },
    ];
    actionSheet('选择启动图', items);
  });
  content.querySelector('#pkgSplashFile')?.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\//.test(file.type)) { toast('请选择图片文件', { type: 'error' }); return; }
    const ext = (file.name.split('.').pop() || 'png').toLowerCase();
    const path = `splash/splash.${ext}`;
    await putBinary(path, file);
    splashChoice = path;
    refreshSplashPreview();
    toast(`启动图已保存到 ${path}`, { type: 'success' });
  });
  content.querySelectorAll('.swatch[data-color]').forEach((b) => b.addEventListener('click', () => {
    content.querySelector('#pkgColor').value = b.dataset.color;
  }));
  for (const id of ['pkgSrcDir', 'pkgEntry', 'pkgUrl', 'pkgPackMode', 'pkgResMode']) {
    content.querySelector('#' + id)?.addEventListener('input', syncSummary);
    content.querySelector('#' + id)?.addEventListener('change', syncSummary);
  }

  function readValidatedForm() {
    const v = currentForm();
    if (!v.name) { toast('请填写应用名称', { type: 'error' }); return null; }
    if (!isValidPackageName(v.packageName)) { toast('软件包名不合法，示例：com.example.app', { type: 'error' }); return null; }
    if (v.targetSdk < v.minSdk) { toast('目标 SDK 不能低于最低 SDK', { type: 'error' }); return null; }
    if (v.websiteUrl) {
      try {
        const u = new URL(v.websiteUrl);
        if (!/^https?:$/i.test(u.protocol)) throw new Error('bad');
      } catch { toast('websiteUrl 必须是有效的 http/https 地址', { type: 'error' }); return null; }
    }
    if ((v.packagingMode === 'ONLINE' || v.resourceMode === 'REMOTE') && !v.websiteUrl) {
      toast(`${v.packagingMode === 'ONLINE' ? 'ONLINE 打包模式' : 'REMOTE 资源模式'}需要填写 websiteUrl`, { type: 'error' });
      return null;
    }
    if (!isWebApp) {
      v.webSourcePath = '';
      const entryName = String(v.entryFileName || '').trim().replace(/^\/+/, '');
      if (!entryName) { toast('请填写入口文件（HTML 或 PHP）', { type: 'error' }); return null; }
      if (!/\.(html?|php)$/i.test(entryName)) { toast('入口文件必须是 .html / .htm / .php 文件', { type: 'error' }); return null; }
      v.entryFileName = entryName;
    }
    const entryFull = v.webSourcePath ? `${v.webSourcePath}/${v.entryFileName}` : v.entryFileName;
    if (!(v.packagingMode === 'ONLINE' && v.resourceMode === 'REMOTE') && state.project.files[entryFull] === undefined) {
      toast(isWebApp ? `WebApp 入口文件不存在：${entryFull}（按 App 清单的 webSourcePath + entryFileName）` : `入口文件不存在：${entryFull}`, { type: 'error' });
      return null;
    }
    if (v.resourceMode === 'REMOTE' && v.packagingMode === 'COMPILE' && /\.php$/i.test(v.entryFileName)) {
      toast('REMOTE 资源模式仅支持静态 HTML 入口，PHP 入口请使用 BUNDLED_ASSETS 或 ONLINE', { type: 'error' });
      return null;
    }
    if (iconChoice && !binaryBlob(iconChoice)) { toast(`iconPath 指向的图标不存在：${iconChoice}`, { type: 'error' }); return null; }
    if (splashChoice && !binaryBlob(splashChoice)) { toast(`splashImagePath 指向的启动图不存在：${splashChoice}`, { type: 'error' }); return null; }
    v.entryFull = entryFull;
    return v;
  }

  async function writeManifestFromForm(v) {
    const patch = {
      appName: v.name, packageName: v.packageName, versionName: v.versionName, versionCode: v.versionCode,
      projectType: v.projectType, websiteUrl: v.websiteUrl,
      webSourcePath: v.webSourcePath, entryFileName: v.entryFileName,
      packagingMode: v.packagingMode, resourceMode: v.resourceMode, startupPerformanceMode: v.startupPerformanceMode,
      iconPath: iconChoice || '', splashImagePath: splashChoice || '',
      minSdk: v.minSdk, targetSdk: v.targetSdk,
      shortName: v.shortName, description: v.description, themeColor: v.themeColor,
    };
    state.project.files = writeWebappManifest(state.project.files, patch);
    state.project.appType = 'webapp';
    state.project.appName = v.name;
    state.project.packageName = v.packageName;
    state.project.versionName = v.versionName;
    state.project.versionCode = v.versionCode;
    state.project.entry = v.entryFull;
    state.project.webSourcePath = v.webSourcePath;
    state.project.iconPath = iconChoice || '';
    state.project.minSdk = v.minSdk;
    state.project.targetSdk = v.targetSdk;
    await saveProject(state.project);
    return readWebappManifest(state.project.files);
  }

  async function runPackage(btn) {
    if (btn.dataset.busy) return;
    const v = readValidatedForm();
    if (!v) return;
    btn.dataset.busy = '1';
    const orig = btn.innerHTML;
    btn.disabled = true;
    try {
      if (state.dirty) persistProject.flush?.();
      const savedManifest = await writeManifestFromForm(v);
      // Every build below reads the just-written WebappManifest.json, never the raw form values.
      const targetKind = savedManifest.projectType;
      btn.innerHTML = `${icon('sync')}<span>${targetKind === 'APK' ? '正在编译 APK…' : '正在打包 PWA…'}</span>`;
      pluginHost.dispatchHooks('package', { project: state.project });
      const resultEl = content.querySelector('#pkgResult');
      if (targetKind === 'APK') {
        const result = await buildProjectApk(state.project, {
          onStep: (step) => {
            if (resultEl) resultEl.innerHTML = `<div class="hint-box" style="margin-top:12px">${icon('sync')}<span>${esc(step.label)}${step.detail ? ' · ' + esc(step.detail) : ''}</span></div>`;
          },
        });
        const buildPath = `build/${result.filename}`;
        const b64 = await blobToBase64(result.blob);
        const bins = { ...binariesOf(state.project) };
        for (const key of Object.keys(bins)) if (key.startsWith('build/') && key !== buildPath) delete bins[key];
        bins[buildPath] = { mime: 'application/vnd.android.package-archive', size: result.totalBytes, b64 };
        state.project.binaries = bins;
        const actualEntry = result.projectEntry || savedManifest.entryFileName || v.entryFull;
        const actualDir = result.sourceRoot !== undefined ? result.sourceRoot : '';
        const actualEntryName = result.entryFileName || ((actualDir && actualEntry.startsWith(actualDir + '/')) ? actualEntry.slice(actualDir.length + 1) : actualEntry);
        state.project.files = writeWebappManifest(state.project.files, {
          webSourcePath: actualDir, entryFileName: actualEntryName, projectType: 'APK',
        });
        state.project.entry = actualEntry;
        state.project.webSourcePath = actualDir;
        await saveProject(state.project);
        renderFileTabs?.();
        renderMobileTree?.();
        const iconLine = result.iconApplied
          ? `图标 ${iconChoice}（已写入 ${result.iconFileCount} 个密度文件）`
          : `图标 WebNeo 默认（${result.iconFileCount ? result.iconFileCount + ' 个文件' : '内置'}）`;
        const splashLine = result.splashApplied ? `启动图 ${splashChoice}` : '无启动图';
        const modeLine = `${result.packagingMode} · ${result.resourceMode} · ${result.startupPerformanceMode}${result.websiteUrl ? ` · ${result.websiteUrl}` : ''}`;
        if (resultEl) {
          resultEl.innerHTML = `<div class="hint-box" style="margin-top:12px;background:color-mix(in srgb, var(--md-sys-color-primary-container) 45%, transparent)">${icon('task_alt')}<span><b>APK 编译完成</b><br><code class="inline-code">${esc(buildPath)}</code> · ${formatBytes(result.totalBytes)}<br><span style="opacity:.85">minSdk ${result.minSdk} · targetSdk ${result.targetSdk} · ${esc(iconLine)}<br>${esc(splashLine)} · ${esc(modeLine)}</span><br><span style="opacity:.7">${esc(result.files.slice(0, 12).join(' · '))}${result.files.length > 12 ? ' …' : ''}</span></span></div>`;
        }
        toast('APK 编译完成，已存入 build/', { type: 'success' });
        const installNow = await confirmDialog({
          title: 'APK 已生成，是否安装？',
          message: `${buildPath} · ${formatBytes(result.totalBytes)} · ${result.packageName} ${result.versionName} (${result.versionCode})。安装需要在系统设置里允许「安装未知应用」。\n若桌面图标还是旧的：先卸载旧版本再装（同包名覆盖安装时，部分桌面会缓存旧图标）。`,
          confirmText: '安装',
          cancelText: '稍后',
        });
        if (installNow) await installApkBlob(result.blob, result.filename);
        return;
      }

      const flat = flattenWebappProject(state.project);
      const result = await buildWebAppZip(flat, { manifest: savedManifest });
      downloadWebApp(result);
      if (resultEl) {
        resultEl.innerHTML = `<div class="hint-box" style="margin-top:12px;background:color-mix(in srgb, var(--md-sys-color-primary-container) 45%, transparent)">${icon('task_alt')}<span><b>PWA 打包完成并已开始下载</b><br>${esc(result.filename)} · ${formatBytes(result.totalBytes)}<br><span style="opacity:.85">${esc(result.packagingMode)} · ${esc(result.resourceMode)} · ${esc(result.startupPerformanceMode)}${result.websiteUrl ? ` · ${esc(result.websiteUrl)}` : ''}</span><br><span style="opacity:.8">先写入 WebappManifest.json，再按清单打包。</span></span></div>`;
      }
      toast('PWA 打包完成', { type: 'success' });
    } catch (err) {
      console.error(err);
      const msg = err.message || String(err);
      const host = content.querySelector('#pkgResult');
      if (host) host.innerHTML = `<div class="hint-box" style="margin-top:12px;background:color-mix(in srgb, #d93025 12%, transparent)">${icon('error')}<span><b>编译失败</b><br>${esc(msg)}</span></div>`;
      toast('编译失败：' + msg, { type: 'error' });
    } finally {
      btn.disabled = false;
      btn.innerHTML = orig;
      delete btn.dataset.busy;
    }
  }

  const initialActionLabel = defaultType === 'PWA' ? '写入清单并打包 PWA' : '写入清单并编译 APK';
  const handle = openSheet({
    title: '编译与打包',
    subtitle: '先写 WebappManifest.json，再按清单编译 · APK / PWA',
    content,
    onClose: () => { if (iconObjectUrl) URL.revokeObjectURL(iconObjectUrl); if (splashObjectUrl) URL.revokeObjectURL(splashObjectUrl); },
    actions: [
      { label: initialActionLabel, icon: defaultType === 'PWA' ? 'deployed_code' : 'android', variant: 'filled', keepOpen: true, onClick: async (h, e) => { await runPackage(e.currentTarget); return false; } },
    ],
  });
  const actionBtn = handle.el.querySelector('.sheet-action');
  const syncAction = () => {
    if (!actionBtn) return;
    const pt = content.querySelector('#pkgType').value;
    actionBtn.innerHTML = `${icon(pt === 'PWA' ? 'deployed_code' : 'android')}<span>${pt === 'PWA' ? '写入清单并打包 PWA' : '写入清单并编译 APK'}</span>`;
    syncSummary();
  };
  content.querySelector('#pkgType')?.addEventListener('change', syncAction);
}

/* ==========================================================================
   Neo Assistant · build_project / network helpers
   ========================================================================== */

async function saveBlobForAi(filename, blob, mime) {
  if (Host.native) {
    try {
      const b64 = await blobToBase64(blob);
      const r = await Host.file.saveDownload(filename, b64, mime);
      return r && r.location ? String(r.location) : '';
    } catch (err) {
      console.warn('[WebNeo] AI 导出文件失败', err);
      return '';
    }
  }
  download(filename, blob, mime);
  return '';
}

/**
 * AI tool `build_project`: package a WebApp project as APK / PWA, keep the result in build/,
 * and hand the file to the browser / Android host for saving.
 */
async function runAiProjectBuild(projectId, format) {
  const target = state.projects.find((p) => p.id === projectId) || (state.project?.id === projectId ? state.project : null);
  if (!target) throw new Error('找不到要打包的项目');
  if (!isWebAppProject(target)) throw new Error('Web 项目不支持 build_project，只有 WebApp 项目可以打包 APK 或 PWA');
  const kind = String(format || '').trim().toLowerCase();
  if (kind !== 'apk' && kind !== 'pwa') throw new Error('format 必须是 apk 或 pwa');
  if (state.project?.id === target.id && state.dirty) {
    try { await persistProject.flush?.(); } catch { /* */ }
  }
  const existing = readWebappManifest(target.files || {});
  const appName = String(existing?.appName || target.appName || target.name || 'WebApp').trim().slice(0, 40) || 'WebApp';
  const packageName = existing?.packageName || target.packageName || defaultPackageName(target.id);
  const versionName = existing?.versionName || target.versionName || '1.0';
  const versionCode = existing?.versionCode || target.versionCode || 1;
  const minSdk = existing?.minSdk ?? (Number(target.minSdk) || 24);
  const targetSdk = existing?.targetSdk ?? (Number(target.targetSdk) || 34);
  const iconChoice = existing?.iconPath || target.iconPath || '';
  const entryPath = String(target.entry || existing?.entryFileName || '');
  const entryDir = entryPath.includes('/') ? entryPath.slice(0, entryPath.lastIndexOf('/')) : '';
  const entryName = entryPath.split('/').pop() || existing?.entryFileName || 'index.html';
  const patch = {
    appName, packageName, versionName, versionCode,
    projectType: kind === 'apk' ? 'APK' : 'PWA',
    webSourcePath: existing ? existing.webSourcePath : entryDir,
    entryFileName: existing ? existing.entryFileName : entryName,
    iconPath: iconChoice,
    minSdk, targetSdk,
  };
  // First write the manifest, then compile strictly from it.
  target.files = writeWebappManifest(target.files || {}, patch);
  target.appType = 'webapp';
  target.appName = appName;
  target.packageName = packageName;
  target.versionName = versionName;
  target.versionCode = versionCode;
  target.webSourcePath = patch.webSourcePath;
  target.entry = patch.webSourcePath ? `${patch.webSourcePath}/${patch.entryFileName}` : patch.entryFileName;
  target.iconPath = iconChoice;
  target.minSdk = minSdk;
  target.targetSdk = targetSdk;
  target.updatedAt = Date.now();
  await saveProject(target);
  const savedManifest = readWebappManifest(target.files);
  pluginHost?.dispatchHooks?.('package', { project: target });

  if (kind === 'apk') {
    const result = await buildProjectApk(target, {});
    const buildPath = `build/${result.filename}`;
    const b64 = await blobToBase64(result.blob);
    const bins = { ...(target.binaries || {}) };
    for (const key of Object.keys(bins)) if (key.startsWith('build/') && /\.apk$/i.test(key) && key !== buildPath) delete bins[key];
    bins[buildPath] = { mime: 'application/vnd.android.package-archive', size: result.totalBytes, b64 };
    target.binaries = bins;
    const actualEntry = result.projectEntry || target.entry || '';
    const actualDir = result.sourceRoot !== undefined
      ? result.sourceRoot
      : (actualEntry.includes('/') ? actualEntry.slice(0, actualEntry.lastIndexOf('/')) : '');
    const actualEntryName = result.entryFileName
      || (actualDir && actualEntry.startsWith(actualDir + '/') ? actualEntry.slice(actualDir.length + 1) : actualEntry);
    target.files = writeWebappManifest(target.files, {
      webSourcePath: actualDir, entryFileName: actualEntryName, projectType: 'APK',
    });
    target.entry = actualEntry;
    target.webSourcePath = actualDir;
    target.updatedAt = Date.now();
    await saveProject(target);
    if (state.project?.id === target.id) {
      state.project = target;
      try { renderFileTabs?.(); renderMobileTree?.(); } catch { /* */ }
    }
    if (state.view === 'projects') renderProjects();
    const savedLocation = await saveBlobForAi(result.filename, result.blob, 'application/vnd.android.package-archive');
    return {
      format: 'apk', filename: result.filename, path: buildPath, bytes: result.totalBytes,
      appName, packageName, versionName, versionCode, minSdk, targetSdk,
      iconApplied: !!result.iconApplied, savedLocation,
      packagingMode: result.packagingMode, resourceMode: result.resourceMode, startupPerformanceMode: result.startupPerformanceMode,
      websiteUrl: result.websiteUrl || '',
    };
  }

  const pwaProject = target.appType === 'webapp' ? target : { ...target, appType: 'webapp' };
  const result = await buildWebAppZip(flattenWebappProject(pwaProject), { manifest: savedManifest });
  const buildPath = `build/${result.filename}`;
  const b64 = await blobToBase64(result.blob);
  const bins = { ...(target.binaries || {}) };
  for (const key of Object.keys(bins)) if (key.startsWith('build/') && /\.zip$/i.test(key) && key !== buildPath) delete bins[key];
  bins[buildPath] = { mime: 'application/zip', size: result.totalBytes, b64 };
  target.binaries = bins;
  target.updatedAt = Date.now();
  await saveProject(target);
  if (state.project?.id === target.id) {
    state.project = target;
    try { renderFileTabs?.(); renderMobileTree?.(); } catch { /* */ }
  }
  if (state.view === 'projects') renderProjects();
  const savedLocation = await saveBlobForAi(result.filename, result.blob, 'application/zip');
  return {
    format: 'pwa', filename: result.filename, path: buildPath, bytes: result.totalBytes,
    appName, files: result.files.length, savedLocation,
    packagingMode: result.packagingMode, resourceMode: result.resourceMode, startupPerformanceMode: result.startupPerformanceMode,
    websiteUrl: result.websiteUrl || '',
  };
}

function isProbablyBinaryContentType(ct) {
  const c = String(ct || '').toLowerCase();
  return /^(image|audio|video|font)\//.test(c) || /application\/(octet-stream|pdf|zip|gzip|x-rar|java-archive|wasm)/.test(c);
}

/**
 * Perform a text HTTP request for Neo Assistant tools. In the Android shell this goes through
 * the native host (no CORS); in a plain browser it falls back to fetch (target must allow CORS).
 */
async function aiHttpRequest(opts = {}) {
  const rawUrl = String(opts.url || '').trim();
  let u;
  try { u = new URL(rawUrl); } catch { throw new Error('URL 不合法'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支持 http:// 或 https:// URL');
  const method = String(opts.method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) throw new Error('不支持的方法：' + method);
  const headers = {};
  if (opts.headers && typeof opts.headers === 'object' && !Array.isArray(opts.headers)) {
    for (const [k, v] of Object.entries(opts.headers)) {
      const key = String(k || '').trim();
      if (!key || v === undefined || v === null) continue;
      headers[key] = String(v);
    }
  }
  let body;
  if (method !== 'GET' && opts.body !== undefined && opts.body !== null) {
    body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
  }
  let maxBytes = Number(opts.maxBytes) || 512 * 1024;
  maxBytes = Math.max(1024, Math.min(1024 * 1024, Math.floor(maxBytes)));

  if (Host.native) {
    if (!Host.net || typeof Host.net.request !== 'function') throw new Error('当前原生壳版本不支持网络请求，请更新 APK');
    return await Host.net.request({ url: u.href, method, headers, body: body ?? '', timeoutMs: 30000, maxBytes });
  }

  const hasContentType = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type');
  if (body && !hasContentType) {
    const trimmed = body.trim();
    headers['Content-Type'] = (trimmed.startsWith('{') || trimmed.startsWith('['))
      ? 'application/json; charset=utf-8'
      : 'text/plain; charset=utf-8';
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  const t0 = performance.now();
  try {
    let res;
    try {
      res = await fetch(u.href, {
        method, headers, body: method === 'GET' ? undefined : body,
        mode: 'cors', credentials: 'omit', redirect: 'follow', signal: ctrl.signal,
      });
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('请求超时（30 秒）');
      throw new Error('WebNeo 环境请求失败（可能是目标站点不允许跨域 CORS 或网络不可达）：' + ((err && err.message) || err) + '。在 WebNeo Android 原生壳内请求不受 CORS 限制');
    }
    const ct = res.headers.get('content-type') || '';
    const buf = await res.arrayBuffer();
    const bytes = buf.byteLength;
    const outHeaders = {};
    res.headers.forEach((v, k) => { outHeaders[k] = v; });
    const binary = isProbablyBinaryContentType(ct);
    const slice = binary ? new Uint8Array(0) : new Uint8Array(buf, 0, Math.min(bytes, maxBytes));
    let text = '';
    if (!binary && slice.length) {
      try { text = new TextDecoder('utf-8').decode(slice); } catch { text = ''; }
    }
    return {
      url: res.url || u.href, status: res.status, ok: res.ok,
      headers: outHeaders, contentType: ct, body: text,
      truncated: !binary && bytes > maxBytes, binary, bytes,
      elapsedMs: Math.round(performance.now() - t0),
    };
  } finally {
    clearTimeout(timer);
  }
}

/* ==========================================================================
   Toolcall 工具（standalone）
   ========================================================================== */

function aiAllToolRows() {
  const pluginTools = pluginHost?.getAiTools?.() || [];
  return [
    ...AI_TOOL_META.map((t) => ({ ...t, plugin: false })),
    ...pluginTools.map((t) => ({
      name: t.name,
      label: t.displayName || t.name,
      desc: t.description || t.displayName || '',
      group: 'plugin',
      icon: 'extension',
      plugin: true,
    })),
  ];
}

function renderToolsPage() {
  const body = $('toolsBody');
  if (!body) return;
  const ai = state.settings.ai;
  if (!ai.tools || typeof ai.tools !== 'object' || Array.isArray(ai.tools)) ai.tools = {};
  const rows = aiAllToolRows();
  const enabledCount = rows.filter((t) => ai.tools[t.name] !== false).length;
  const groupHtml = (g) => {
    const items = rows.filter((t) => t.group === g.id);
    if (g.id === 'plugin' && !items.length) {
      return `<section class="tool-group" data-tool-group="plugin">
        <div class="tool-group-head"><div class="tool-group-title">${esc(g.title)}</div><div class="tool-group-desc">${esc(g.desc)}</div></div>
        <div class="tools-empty">还没有插件提供 Toolcall 工具。</div>
      </section>`;
    }
    if (!items.length) return '';
    return `<section class="tool-group" data-tool-group="${esc(g.id)}">
      <div class="tool-group-head"><div class="tool-group-title">${esc(g.title)}</div><div class="tool-group-desc">${esc(g.desc)}</div></div>
      ${items.map((t) => `<div class="tool-page-row" data-tool="${esc(t.name)}">
        <div class="tool-page-main">
          <span class="tool-page-ic">${icon(t.icon || 'build')}</span>
          <div style="min-width:0">
            <div class="tool-page-name">${esc(t.label || t.name)} <code class="tool-page-code">${esc(t.name)}</code></div>
            <div class="tool-page-desc">${esc(t.desc || '')}</div>
          </div>
        </div>
        <md-switch data-tool-page-switch="${esc(t.name)}" ${ai.tools[t.name] !== false ? 'selected' : ''}></md-switch>
      </div>`).join('')}
    </section>`;
  };
  body.innerHTML = `
    <div class="tools-overview">
      <div>
        <div class="tools-overview-title">已启用 <span id="toolsEnabledCount">${enabledCount}</span> / ${rows.length} 个工具</div>
        <div class="tools-overview-desc">Agent 模式关闭时不会调用任何工具；这里控制可以发送给模型的 Toolcall 工具列表。</div>
      </div>
      <div class="tools-overview-actions">
        <button type="button" class="btn btn-tonal btn-sm" id="toolsEnableAll">全开</button>
        <button type="button" class="btn btn-text btn-sm" id="toolsDisableAll">全关</button>
      </div>
    </div>
    <div class="hint-box">${icon('info')}<span>关闭某个工具后，它不会出现在模型的工具清单中（Harness 节俭档下也不会进入 qz_tool 枚举）；即使模型强行请求，WebNeo 也会拒绝执行。<b>build_project 只对 WebApp 项目生效</b>，Web 项目请求会被直接拒绝。</span></div>
    ${AI_TOOL_GROUPS.map(groupHtml).join('')}`;

  const persist = () => {
    saveSettings(state.settings);
    window.__webneoAI?.updateHeader();
  };
  const refreshCount = () => {
    const el = $('toolsEnabledCount');
    if (el) el.textContent = String(rows.filter((t) => state.settings.ai.tools[t.name] !== false).length);
  };
  body.querySelectorAll('[data-tool-page-switch]').forEach((sw) => sw.addEventListener('change', (e) => {
    const name = sw.dataset.toolPageSwitch;
    state.settings.ai.tools[name] = !!e.target.selected;
    persist();
    refreshCount();
  }));
  $('toolsEnableAll')?.addEventListener('click', () => {
    state.settings.ai.tools = {};
    persist();
    renderToolsPage();
  });
  $('toolsDisableAll')?.addEventListener('click', () => {
    for (const t of aiAllToolRows()) state.settings.ai.tools[t.name] = false;
    persist();
    renderToolsPage();
  });
}

function openToolsPage() {
  const page = $('toolsPage');
  if (!page) return;
  renderToolsPage();
  openOverlayPage(page);
  const scroller = page.querySelector('.tools-scroll');
  if (scroller) scroller.scrollTop = 0;
}

function closeToolsPage() {
  const page = $('toolsPage');
  if (!page) return;
  closeOverlayPage(page);
}

function initToolsPage() {
  const page = $('toolsPage');
  if (!page) return;
  const back = $('toolsBack');
  if (back) back.innerHTML = icon('arrow_back');
  back?.addEventListener('click', closeToolsPage);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && page.classList.contains('open')) {
      e.preventDefault();
      closeToolsPage();
    }
  });
  renderToolsPage();
}

/* ==========================================================================
   感谢项目及相关资源（standalone）
   ========================================================================== */

const CREDIT_ITEMS = [
  { name: 'Monaco Editor', ver: '0.52.2', by: 'Microsoft', license: 'MIT', color: '#007acc', mark: 'M', desc: '本地离线代码编辑器核心，提供语法高亮、自动补全、查找替换、Minimap 等编辑能力。' },
  { name: 'VS Code 语言服务', ver: '随 Monaco 打包', by: 'Microsoft / VS Code', license: 'MIT', color: '#007acc', mark: 'VS', desc: 'vscode-html-languageservice、vscode-css-languageservice、vscode-json-languageservice 与 vscode-languageserver-textdocument，提供 HTML / CSS / JSON 的补全、悬停、诊断与格式化。' },
  { name: 'TypeScript', ver: '5.4', by: 'Microsoft', license: 'Apache-2.0', color: '#3178c6', mark: 'TS', desc: 'Monaco 内置的 JavaScript / TypeScript 语言服务，提供语义补全、签名提示、诊断与格式化。' },
  { name: '@material/web', ver: '2.4.0', by: 'Google', license: 'Apache-2.0', color: '#6750a4', mark: 'M3', desc: 'Material Design 3 Web Components，提供开关等界面控件。' },
  { name: 'Lit', ver: '随 @material/web 打包', by: 'Google', license: 'BSD-3-Clause', color: '#324fff', mark: 'Lit', desc: 'Material Web Components 的底层模板与响应式渲染库（lit、lit-html、@lit/reactive-element）。' },
  { name: '@material/material-color-utilities', ver: '0.3.0', by: 'Google', license: 'Apache-2.0', color: '#6750a4', mark: 'MC', desc: 'Material You 动态配色算法，根据主题色生成整套 MD3 色彩令牌。' },
  { name: 'Material Symbols Rounded', ver: '0.51.0', by: 'Google', license: 'Apache-2.0', color: '#1a73e8', mark: 'MS', desc: '界面使用的离线 SVG 图标集（Rounded 400）。' },
  { name: 'JetBrains Mono', ver: 'Regular', by: 'JetBrains', license: 'OFL-1.1', color: '#0f9d58', mark: 'JB', desc: '编辑器默认代码字体，随应用本地打包，采用 SIL Open Font License 1.1 协议发布。' },
  { name: 'Fira Code', ver: 'Regular', by: 'The Fira Code Project Authors', license: 'OFL-1.1', color: '#e64a19', mark: 'FC', desc: '可选编辑器代码字体，随应用本地打包，采用 SIL Open Font License 1.1 协议发布。' },
  { name: 'Source Code Pro', ver: 'Regular', by: 'Adobe', license: 'OFL-1.1', color: '#d97706', mark: 'SCP', desc: '可选编辑器代码字体，随应用本地打包，采用 SIL Open Font License 1.1 协议发布。' },
  { name: 'php-wasm', ver: '0.2.0', by: 'Sean Morris', license: 'Apache-2.0 / GPL-2.0（双许可）', color: '#777bb4', mark: 'WASM', desc: '将 PHP 编译为 WebAssembly 的本地运行时，让 WebNeo 能在本地离线执行 PHP 页面。' },
  { name: 'WeakerMap', ver: '随 php-wasm 打包', by: 'Sean Morris', license: 'Apache-2.0', color: '#4f5b93', mark: 'WM', desc: 'php-wasm 内部使用的 Map 兼容实现。' },
  { name: 'PHP', ver: '8.4', by: 'The PHP Group', license: 'PHP License 3.01', color: '#777bb4', mark: 'php', desc: 'WebNeo 内置的 PHP 语言运行时，提供 include / require、Session、PDO 等能力。' },
  { name: 'PGlite', ver: '', by: 'ElectricSQL', license: 'Apache-2.0', color: '#f0b429', mark: 'PG', desc: '运行在 WebNeo 中的 PostgreSQL（WASM），为 PDO 模板提供本地数据库后端，数据保存在 IndexedDB。' },
  { name: 'PostgreSQL', ver: '', by: 'PostgreSQL Global Development Group', license: 'PostgreSQL License', color: '#336791', mark: 'PG', desc: 'PGlite 使用的数据库内核。' },
  { name: 'Android Open Source Project', ver: '', by: 'Google / AOSP', license: 'Apache-2.0', color: '#3ddc84', mark: 'A', desc: '原生宿主 Shell 所基于的 Android 平台与 WebView 运行环境。' },
];

const CREDIT_LICENSE_URLS = {
  'MIT': 'https://opensource.org/license/mit',
  'Apache-2.0': 'https://www.apache.org/licenses/LICENSE-2.0',
  'BSD-3-Clause': 'https://opensource.org/license/bsd-3-clause',
  'GPL-2.0': 'https://www.gnu.org/licenses/old-licenses/gpl-2.0.html',
  'PHP License 3.01': 'https://www.php.net/license/3_01.txt',
  'PostgreSQL License': 'https://www.postgresql.org/about/licence/',
  'OFL-1.1': 'https://openfontlicense.org/open-font-license-official-text/',
};

function renderCreditsPage() {
  const body = $('creditsBody');
  if (!body || body.dataset.rendered) return;
  body.dataset.rendered = '1';
  const phpPath = ICON_PATHS.php || '';
  const licenseTag = (name) => {
    const url = CREDIT_LICENSE_URLS[name];
    return url
      ? `<a class="credit-license credit-license-link" href="${url}" data-ext="${url}" target="_blank" rel="noopener">${esc(name)}</a>`
      : `<span class="credit-license">${esc(name)}</span>`;
  };
  const licenseLinks = (lic) => {
    const s = String(lic || '');
    if (s === 'Apache-2.0 / GPL-2.0（双许可）') {
      return `${licenseTag('Apache-2.0')}<span class="credit-license-or">/</span>${licenseTag('GPL-2.0')}<span class="credit-license-or">（双许可）</span>`;
    }
    return licenseTag(s);
  };
  body.innerHTML = `
    <div class="credits-php-card">
      <div class="credits-php-logo-wrap">
        <svg class="credits-php-logo" viewBox="0 -1 100 50" role="img" aria-label="PHP Logo">
          <g fill="#777BB4">${phpPath}</g>
        </svg>
      </div>
      <div class="credits-php-text">
        <div class="credits-php-title">PHP Logo</div>
        <div class="credits-php-desc">设计：Colin Viebrock</div>
        <div class="credits-php-desc">采用 Creative Commons Attribution-ShareAlike 4.0 协议发布</div>
        <a class="credit-license credit-license-link" href="https://creativecommons.org/licenses/by-sa/4.0/" data-ext="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>
      </div>
    </div>
    <div class="credits-list">
      ${CREDIT_ITEMS.map((it) => `
        <div class="credit-item">
          <span class="credit-mark" style="--cm:${it.color}">${esc(it.mark)}</span>
          <div class="credit-main">
            <div class="credit-head">
              <div class="credit-name-row"><span class="credit-name">${esc(it.name)}</span>${it.ver ? `<span class="credit-ver">${esc(it.ver)}</span>` : ''}</div>
              <div class="credit-licenses">${licenseLinks(it.license)}</div>
            </div>
            <div class="credit-by">${esc(it.by)}</div>
            <div class="credit-desc">${esc(it.desc)}</div>
          </div>
        </div>`).join('')}
    </div>`;
}

// 从设置页进入「关于 / 感谢」页时记录来源，退出时回到设置页（保留原来的设置分类或回到设置主页）。
let settingsReturnTarget = null; // 'hub' | 设置分类 id | null

function settingsOriginTarget() {
  const page = $('settingsPage');
  if (!page || !page.classList.contains('open')) return 'hub';
  if (!page.classList.contains('in-detail')) return 'hub';
  return page.dataset.settingsCategory || 'hub';
}

function returnToSettingsAfterOverlay() {
  const target = settingsReturnTarget;
  settingsReturnTarget = null;
  const page = $('settingsPage');
  if (page && page.classList.contains('open')) {
    // 设置页还留在下层：回到进入前的分类即可
    if (target && target !== 'hub' && findSettingsCategory(target)) openSettingsCategory(target);
    else showSettingsHub();
    return;
  }
  openSettingsPage(target && target !== 'hub' ? target : undefined);
}

function openCreditsPage(returnTarget) {
  const page = $('creditsPage');
  if (!page) return;
  settingsReturnTarget = returnTarget && returnTarget !== undefined ? returnTarget : 'hub';
  renderCreditsPage();
  page.classList.add('open');
  page.setAttribute('aria-hidden', 'false');
  const scroller = page.querySelector('.credits-scroll');
  if (scroller) scroller.scrollTop = 0;
}

function closeCreditsPage() {
  const page = $('creditsPage');
  if (!page) return;
  const wasOpen = page.classList.contains('open');
  page.classList.remove('open');
  page.setAttribute('aria-hidden', 'true');
  if (wasOpen) returnToSettingsAfterOverlay();
}

function initCreditsPage() {
  const page = $('creditsPage');
  if (!page) return;
  renderCreditsPage();
  const back = $('creditsBack');
  if (back) back.innerHTML = icon('arrow_back');
  back?.addEventListener('click', closeCreditsPage);
  page.addEventListener('click', (e) => {
    const link = e.target.closest('[data-ext]');
    if (!link) return;
    e.preventDefault();
    openExternalUrl(link.dataset.ext);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && page.classList.contains('open')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeCreditsPage();
    }
  });
}

/* ==========================================================================
   关于页（standalone）
   ========================================================================== */

const GITHUB_REPO_URL = 'https://github.com/DavisSinus/WebNeo';
const UPDATE_REPO_SLUG = 'DavisSinus/WebNeo';
const UPDATE_API_URL = `https://api.github.com/repos/${UPDATE_REPO_SLUG}/releases?per_page=30`;
const APP_VERSION = 'V1.0 Beta 4';
const QQ_GROUP = '1082060575';
const BILI_UID = '1352017929';
const QQ_GROUP_SCHEME = `mqqapi://card/show_pslcard?src_type=internal&version=1&uin=${QQ_GROUP}&card_type=group&source=qrcode`;

function openAboutPage(returnTarget) {
  const page = $('aboutPage');
  if (!page) return;
  settingsReturnTarget = returnTarget && returnTarget !== undefined ? returnTarget : 'hub';
  const ver = window.__webneoVersion || APP_VERSION;
  const verEl = $('aboutVersion');
  if (verEl) verEl.textContent = `版本 ${ver}`;
  if (!_lastAvailableRelease) updateAboutUpdateRow('idle');
  page.classList.add('open');
  page.setAttribute('aria-hidden', 'false');
  const scroller = page.querySelector('.about-scroll');
  if (scroller) scroller.scrollTop = 0;
}

function closeAboutPage() {
  const page = $('aboutPage');
  if (!page) return;
  const wasOpen = page.classList.contains('open');
  page.classList.remove('open');
  page.setAttribute('aria-hidden', 'true');
  if (wasOpen) returnToSettingsAfterOverlay();
}

/** Jump straight into the QQ group card (native intent in the Android shell, copy fallback elsewhere). */
function joinQQGroup() {
  if (Host.native) {
    const fallbackCopy = () => copyText(QQ_GROUP)
      .then(() => toast(`群号 ${QQ_GROUP} 已复制，去 QQ 搜索加入`, { type: 'success', duration: 3200 }))
      .catch(() => toast(`QQ 群：${QQ_GROUP}`, { duration: 3600 }));
    Host.intent.open(QQ_GROUP_SCHEME)
      .then(() => toast('正在打开 QQ…', { duration: 1600 }))
      .catch(fallbackCopy);
    return;
  }
  // Plain browser: hand the number over so the user can join in two taps.
  copyText(QQ_GROUP)
    .then(() => toast(`群号 ${QQ_GROUP} 已复制，去 QQ 搜索加入`, { type: 'success', duration: 3200 }))
    .catch(() => toast(`QQ 群：${QQ_GROUP}`, { duration: 3600 }));
}

/** Open an external link: native shell → system browser via Host.intent (copy fallback), browser → new tab. */
function openExternalUrl(url) {
  if (Host.native) {
    Host.intent.open(url)
      .then(() => toast('正在打开外部链接…', { duration: 1400 }))
      .catch(() => copyText(url)
        .then(() => toast(`链接已复制：${url}`, { type: 'success', duration: 3000 }))
        .catch(() => toast(url, { duration: 3600 })));
    return;
  }
  let opened = null;
  try { opened = window.open(url, '_blank'); } catch { opened = null; }
  if (opened) {
    try { opened.opener = null; } catch { /* cross-origin window: ignore */ }
    return;
  }
  // Popup blockers often reject window.open triggered asynchronously from the preview iframe.
  copyText(url)
    .then(() => toast('外部链接已复制，可在浏览器粘贴打开', { type: 'success', duration: 3200 }))
    .catch(() => toast(url, { duration: 3600 }));
}

/* ==========================================================================
   检查更新（以 GitHub Releases 为准）
   ========================================================================== */

let _updateCheckPromise = null;
let _lastAvailableRelease = null;
let _updateSheetHandle = null;

/** 从版本字符串中提取数字序列：V1.0 Beta 4.0.1 Test 2 → [1, 0, 4, 0, 1, 2] */
function versionParts(value) {
  const matches = String(value || '').match(/\d+/g);
  return matches ? matches.map((n) => parseInt(n, 10)) : [];
}

/** 逐段比较两个版本号；返回 1 表示 a 更新，-1 表示 b 更新，0 表示相同。 */
function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function releaseVersionLabel(release) {
  return String((release && (release.name || release.tag_name)) || '').trim();
}

function updateAboutUpdateRow(state, latestName) {
  const row = $('aboutUpdate');
  const desc = $('aboutUpdateDesc');
  const trail = $('aboutUpdateTrail');
  if (!row || !desc) return;
  row.classList.toggle('checking', state === 'checking');
  if (state === 'checking') {
    desc.textContent = `当前版本 ${APP_VERSION} · 正在检查 GitHub Releases…`;
    if (trail) trail.innerHTML = icon('refresh');
  } else if (state === 'available') {
    desc.textContent = `当前版本 ${APP_VERSION} · 发现新版本 ${latestName || ''}`;
    if (trail) trail.innerHTML = icon('chevron_right');
  } else if (state === 'latest') {
    desc.textContent = `当前版本 ${APP_VERSION} · 已是最新版本`;
    if (trail) trail.innerHTML = icon('check_circle');
  } else if (state === 'error') {
    desc.textContent = `当前版本 ${APP_VERSION} · 检查失败，点击重试`;
    if (trail) trail.innerHTML = icon('chevron_right');
  } else {
    desc.textContent = `当前版本 ${APP_VERSION} · 从 GitHub Releases 检查更新`;
    if (trail) trail.innerHTML = icon('chevron_right');
  }
}

async function fetchLatestRelease() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(UPDATE_API_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      signal: ctrl.signal,
    });
    if (!res.ok) {
      if (res.status === 403 || res.status === 429) throw new Error('GitHub API 请求过于频繁，请稍后再试');
      throw new Error(`GitHub API 返回 ${res.status}`);
    }
    const list = await res.json();
    if (!Array.isArray(list)) throw new Error('GitHub Releases 数据格式异常');
    const candidates = list.filter((r) => r && !r.draft && releaseVersionLabel(r));
    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      const ta = new Date(a.published_at || a.created_at || 0).getTime() || 0;
      const tb = new Date(b.published_at || b.created_at || 0).getTime() || 0;
      if (ta !== tb) return tb - ta;
      return (b.id || 0) - (a.id || 0);
    });
    return candidates[0];
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('请求超时');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function showUpdateDialog(release) {
  if (_updateSheetHandle || !release) return;
  const latestName = releaseVersionLabel(release) || '新版本';
  const notes = String(release.body || '').trim();
  const published = release.published_at ? new Date(release.published_at) : null;
  const dateStr = published && !Number.isNaN(published.getTime())
    ? `${published.getFullYear()}-${String(published.getMonth() + 1).padStart(2, '0')}-${String(published.getDate()).padStart(2, '0')}`
    : '';
  const releaseUrl = release.html_url || `${GITHUB_REPO_URL}/releases/latest`;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const apkAsset = assets.find((a) => a && /\.apk$/i.test(a.name || '') && a.browser_download_url);
  const content = `
    <div class="update-dialog">
      <div class="update-dialog-hero">
        <span class="update-dialog-ic">${icon('rocket_launch')}</span>
        <div class="update-dialog-head">
          <div class="update-dialog-latest">${esc(latestName)}</div>
          <div class="update-dialog-current">当前版本 ${esc(APP_VERSION)}${dateStr ? ` · 发布于 ${esc(dateStr)}` : ''}</div>
        </div>
      </div>
      <div class="update-dialog-notes-title">更新内容</div>
      <pre class="update-dialog-notes">${esc(notes || '该版本没有填写更新说明。')}</pre>
    </div>`;
  const actions = [];
  if (apkAsset) {
    actions.push({ label: '下载 APK', icon: 'download', variant: 'filled', onClick: () => { openExternalUrl(apkAsset.browser_download_url); } });
    actions.push({ label: '发布页', icon: 'open_in_new', variant: 'tonal', onClick: () => { openExternalUrl(releaseUrl); } });
  } else {
    actions.push({ label: '前往下载', icon: 'open_in_new', variant: 'filled', onClick: () => { openExternalUrl(releaseUrl); } });
  }
  actions.push({ label: '稍后再说', onClick: () => {} });
  _updateSheetHandle = openSheet({
    title: '发现新版本',
    subtitle: `GitHub Releases · ${UPDATE_REPO_SLUG}`,
    content,
    actions,
    className: 'sheet-update',
    onClose: () => { _updateSheetHandle = null; },
  });
}

async function checkForUpdates({ manual = false } = {}) {
  if (manual) updateAboutUpdateRow('checking');
  if (!_updateCheckPromise) {
    _updateCheckPromise = (async () => {
      try {
        const release = await fetchLatestRelease();
        if (!release) return { status: 'empty' };
        const latestName = releaseVersionLabel(release);
        return compareVersions(latestName, APP_VERSION) > 0
          ? { status: 'update', release, latestName }
          : { status: 'latest' };
      } catch (error) {
        return { status: 'error', error };
      } finally {
        _updateCheckPromise = null;
      }
    })();
  }
  const result = await _updateCheckPromise;
  if (result.status === 'update') {
    _lastAvailableRelease = result.release;
    updateAboutUpdateRow('available', result.latestName);
    showUpdateDialog(result.release);
  } else if (result.status === 'latest') {
    _lastAvailableRelease = null;
    updateAboutUpdateRow('latest');
    if (manual) toast(`已是最新版本（${APP_VERSION}）`, { type: 'success' });
  } else if (result.status === 'empty') {
    if (manual) toast('没有找到可用的 Release', { type: 'error' });
  } else {
    console.warn('[WebNeo] 检查更新失败:', result.error);
    if (manual) {
      updateAboutUpdateRow('error');
      toast(`检查更新失败：${result.error?.message || '网络错误'}`, { type: 'error', duration: 3200 });
    }
  }
  return result;
}

function initAboutPage() {
  const page = $('aboutPage');
  if (!page) return;
  const back = $('aboutBack');
  if (back) back.innerHTML = icon('arrow_back');
  const noteIc = $('aboutNoteIc');
  if (noteIc) noteIc.innerHTML = icon('info');
  const qqTrail = $('aboutQQTrail');
  if (qqTrail) qqTrail.innerHTML = icon('chevron_right');
  const biliTrail = $('aboutBiliTrail');
  if (biliTrail) biliTrail.innerHTML = icon('chevron_right');
  const ghTrail = $('aboutGithubTrail');
  if (ghTrail) ghTrail.innerHTML = icon('chevron_right');
  updateAboutUpdateRow(_lastAvailableRelease ? 'available' : 'idle', releaseVersionLabel(_lastAvailableRelease));
  $('aboutUpdate')?.addEventListener('click', () => {
    if (_updateCheckPromise) return;
    checkForUpdates({ manual: true }).catch(() => {});
  });
  back?.addEventListener('click', closeAboutPage);
  $('aboutQQ')?.addEventListener('click', joinQQGroup);
  const storageRow = $('aboutStorage');
  if (storageRow && Host.native) {
    storageRow.hidden = false;
    Host.system.info().then((info) => {
      const desc = $('aboutStorageDesc');
      if (desc && info && info.projectsRoot) desc.textContent = info.projectsRoot;
    }).catch(() => { /* cosmetic */ });
  }
  $('aboutGithub')?.addEventListener('click', (e) => {
    if (!Host.native) return;   // plain browser: the anchor itself opens the repo in a new tab
    e.preventDefault();
    openExternalUrl(GITHUB_REPO_URL);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && page.classList.contains('open')) closeAboutPage();
  });
}

/** AI 写入 / 删除文件前的确认弹窗：展示项目、路径、行数变化与内容预览。 */
function confirmAiAction(info) {
  return new Promise((resolve) => {
    let decided = false;
    const finish = (v) => { if (decided) return; decided = true; resolve(v); };
    const act = info.action;                 // 'overwrite' | 'create' | 'delete'
    const isDel = act === 'delete';
    const verb = act === 'overwrite' ? '覆盖' : act === 'create' ? '创建' : '删除';
    const oldText = String(info.oldContent || '');
    const newText = String(info.newContent || '');
    const oldCount = oldText ? oldText.split('\n').length : 0;
    const newCount = newText ? newText.split('\n').length : 0;
    let summary;
    if (isDel) summary = `删除整个文件 · ${oldCount} 行 · ${oldText.length} 字符会被移除`;
    else if (act === 'create') summary = `新文件 · ${newCount} 行 · ${newText.length} 字符`;
    else summary = `覆盖已有内容 · ${oldCount} 行 → ${newCount} 行 · ${oldText.length} → ${newText.length} 字符`;
    const previewSrc = isDel ? oldText : newText;
    const preview = previewSrc.split('\n').slice(0, 10).join('\n');
    const previewLabel = isDel ? '将被删除的内容（前 10 行）' : act === 'overwrite' ? '写入后的内容（前 10 行）' : '新文件内容（前 10 行）';
    const content = `
      <div class="ai-confirm">
        <div class="pp-head"><span class="pp-icon">${icon('wand_stars')}</span><div class="pp-info"><div class="pp-name">Neo Assistant 请求${verb}文件</div><div class="pp-by">项目「${esc(info.project?.name || '')}」 · ${esc(info.path)}</div></div></div>
        <div class="pp-section">${esc(summary)}</div>
        <div class="pp-section">${esc(previewLabel)}</div>
        <pre class="docs-pre ai-confirm-pre">${esc(preview)}</pre>
        <div class="pp-note">${icon(info.danger ? 'warning' : 'lock')}<span>${info.danger ? `危险操作：${esc(info.danger)}。自动审批模式仍会保留这次弹窗确认；拒绝后 AI 不会重试这次改动。` : (info.crossProject ? '当前是首页的全局对话，可以直接操作任意项目；每次写入 / 删除仍会先征得你的同意。拒绝后 AI 不会重试这次改动。' : '项目内对话只能修改当前打开的项目；每次写入 / 删除都会先征得你的同意。拒绝后 AI 不会重试这次改动。')}</span></div>
      </div>`;
    openSheet({
      title: info.danger ? `危险操作确认：允许 Neo Assistant ${verb}这个文件吗？` : `允许 Neo Assistant ${verb}这个文件吗？`,
      subtitle: info.danger ? '自动审批模式下，危险操作仍需你确认' : '确认后才会写入项目',
      content,
      className: 'sheet-ai-confirm',
      onClose: () => finish(false),
      actions: [
        { label: '拒绝', onClick: () => { finish(false); return true; } },
        { label: `允许${verb}`, icon: isDel ? 'delete' : 'save', variant: 'filled', onClick: () => { finish(true); return true; } },
      ],
    });
  });
}

async function exportSingleHtml() {
  if (!state.project) return;
  const html = await buildStandaloneHtml(state.project);
  const name = safeFileName(state.project.name) + '.html';
  download(name, html, 'text/html;charset=utf-8');
  toast(`已导出单文件 HTML：${name}`, { type: 'success' });
}

/* ==========================================================================
   Command palette
   ========================================================================== */

function coreCommands() {
  return [
    { id: 'core.projects', title: '打开项目列表', icon: 'folder_open', run: () => navigate('projects') },
    { id: 'core.preview', title: '运行并查看预览', icon: 'play_arrow.fill', run: () => navigate('preview') },
    { id: 'core.visual', title: '打开可视化编辑', icon: 'design_services', run: () => navigate('visual') },
    { id: 'core.problems', title: '查看问题清单', icon: 'bug_report', run: () => openProblemsSheet() },
    { id: 'core.plugins', title: '管理插件', icon: 'extension', run: () => navigate('plugins') },
    { id: 'core.ai', title: '打开 Neo Assistant', icon: 'wand_stars', run: () => ai.show() },
    { id: 'core.newfile', title: '新建文件…', icon: 'note_add', run: async () => { const p = await promptNewFileName(); if (p) createFile(p.trim(), defaultContentForExt(p)); } },
    { id: 'core.format', title: '格式化当前文件', icon: 'format_align_left', run: () => doFormat() },
    { id: 'core.theme', title: '切换深色 / 浅色主题', icon: isDarkMode(state.settings.themeMode) ? 'light_mode' : 'dark_mode', run: () => {
      state.settings.themeMode = isDarkMode(state.settings.themeMode) ? 'light' : 'dark';
      saveSettings(state.settings); applyThemeNow(); toast(state.settings.themeMode === 'dark' ? '已切换到深色主题' : '已切换到浅色主题');
    } },
    { id: 'core.package', title: '打包项目（APK / PWA）…', icon: 'deployed_code', run: () => openPackageSheet() },
    { id: 'core.export-json', title: '导出项目 JSON', icon: 'download', run: () => { if (!state.project) return; download(`${safeFileName(state.project.name)}.webneo.json`, exportProjectJson(state.project), 'application/json'); toast('已导出项目 JSON', { type: 'success' }); } },
    { id: 'core.export-html', title: '导出单文件 HTML', icon: 'ios_share', run: () => exportSingleHtml() },
    { id: 'core.settings', title: '打开设置', icon: 'settings', run: () => openSettingsPage() },
    { id: 'core.about', title: '关于 WebNeo', icon: 'info', run: () => openAboutPage() },
  ];
}

function openCommandPalette() {
  const all = [...coreCommands(), ...pluginHost.getCommands()];
  const content = document.createElement('div');
  content.innerHTML = `
    <div style="position:sticky;top:0;z-index:2;background:var(--md-sys-color-surface-container-low);padding-bottom:10px">
      <input class="inp" id="paletteInput" placeholder="搜索命令，例如：预览、格式化、插件命令…" autocomplete="off" spellcheck="false">
    </div>
    <div class="opt-list" id="paletteList"></div>`;
  const sh = openSheet({ title: '命令面板', subtitle: '核心命令与已启用插件提供的命令', content, className: 'sheet-palette' });
  const input = content.querySelector('#paletteInput');
  const list = content.querySelector('#paletteList');
  const render = (q) => {
    const query = (q || '').trim().toLowerCase();
    const items = all.filter((c) => !query || c.title.toLowerCase().includes(query) || (c.sourceName || '').toLowerCase().includes(query));
    list.innerHTML = items.length ? items.map((c, i) => `
      <button class="opt-row" data-cmd="${esc(c.id)}">
        <span class="opt-ic">${icon(c.icon || 'bolt')}</span>
        <span class="opt-text"><span class="opt-name">${esc(c.title)}</span>${c.pluginCommand ? `<span class="opt-sub">插件 · ${esc(c.sourceName || '')}</span>` : ''}</span>
        <span class="action-trailing">${icon('chevron_right')}</span>
      </button>`).join('') : '<p class="docs-p" style="padding:14px 8px">没有匹配的命令</p>';
    list.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('click', () => {
      const cmd = all.find((c) => c.id === b.dataset.cmd);
      sh.close();
      setTimeout(() => { try { cmd?.run(); } catch (e) { toast('命令执行出错：' + e.message, { type: 'error' }); } }, 80);
    }));
  };
  render('');
  input.addEventListener('input', () => render(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = list.querySelector('[data-cmd]'); if (first) first.click(); }
  });
  setTimeout(() => input.focus(), 320);
}

/* ==========================================================================
   Settings sheet
   ========================================================================== */

const SEED_SWATCHES = ['#1E8FFF', '#0A84FF', '#2563EB', '#005FB0', '#0EA5E9', '#06B6D4', '#00696D', '#0F766E', '#6750A4', '#C2185B'];
const AI_PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'qwen', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'custom', name: '自定义', baseUrl: '', model: '' },
];
const AI_TOOL_META = [
  { name: 'list_projects', label: '查看所有项目', group: 'project', icon: 'folder_special', desc: '查看 WebNeo 全部项目的名称、类型、文件数、入口与 id' },
  { name: 'list_files', label: '查看项目文件', group: 'project', icon: 'folder_open', desc: '查看指定项目的文件清单与行数' },
  { name: 'read_file', label: '读取文件', group: 'project', icon: 'description', desc: '读取指定项目里的文件内容' },
  { name: 'write_file', label: '写入文件', group: 'project', icon: 'save', desc: '创建或覆盖写入文件（每次执行前会请用户确认；项目内对话仅限当前项目）' },
  { name: 'delete_file', label: '删除文件', group: 'project', icon: 'delete', desc: '删除项目文件（每次执行前会请用户确认；不能删除唯一入口 HTML）' },
  { name: 'build_project', label: '打包项目', group: 'build', icon: 'deployed_code', desc: '把 WebApp 项目直接打包为 APK 或 PWA WebApp ZIP；仅 WebApp 项目可用，Web 项目请求会被拒绝' },
  { name: 'visit_url', label: '查看网页源码', group: 'network', icon: 'language', desc: '读取指定网页的 HTML 源代码，方便参考页面结构与样式（支持 http/https）' },
  { name: 'http_get', label: 'HTTP GET', group: 'network', icon: 'web_asset', desc: '调用外部 API 发起 HTTP GET 请求，返回状态码、响应头与响应体' },
  { name: 'http_post', label: 'HTTP POST', group: 'network', icon: 'web_asset', desc: '调用外部 API 发起 HTTP POST 请求，支持自定义请求头和请求体' },
  { name: 'http_put', label: 'HTTP PUT', group: 'network', icon: 'web_asset', desc: '调用外部 API 发起 HTTP PUT 请求，支持自定义请求头和请求体' },
  { name: 'http_delete', label: 'HTTP DELETE', group: 'network', icon: 'web_asset', desc: '调用外部 API 发起 HTTP DELETE 请求，支持自定义请求头和请求体' },
];
const AI_TOOL_GROUPS = [
  { id: 'project', title: '项目与文件', desc: '读取、创建、修改和删除 WebNeo 项目文件' },
  { id: 'build', title: '构建打包', desc: '让 Neo Assistant 直接把 WebApp 项目打包成安装包或 PWA' },
  { id: 'network', title: '网络与调试', desc: '查看网页源代码、调用外部 API（支持自定义请求头和请求体）' },
  { id: 'plugin', title: '插件工具', desc: '由已安装插件提供的 Toolcall 能力' },
];

/** Keep legacy single-profile fields (used by plugins for `configured`) in sync with the active profile. */
function syncAiLegacyFields() {
  const ai = state.settings.ai;
  if (!ai) return;
  const p = getActiveAiProfile(state.settings);
  if (p) {
    ai.provider = p.provider || ai.provider || 'custom';
    ai.baseUrl = p.baseUrl || '';
    ai.model = p.model || '';
    ai.apiKey = p.apiKey || '';
    ai.apiKeyEnc = p.apiKeyEnc || null;
  } else {
    ai.apiKey = '';
    ai.apiKeyEnc = null;
  }
}

function aiProfileCardHtml(p, activeId) {
  const isActive = p.id === activeId;
  const models = Array.isArray(p.models) ? p.models : [];
  return `<div class="ai-profile-card ${isActive ? 'active' : ''}" data-id="${esc(p.id)}">
    <div class="ai-profile-head">
      <div class="ai-profile-title">${esc(p.name || '未命名服务')}</div>
      ${isActive ? `<span class="ai-badge">当前使用</span>` : `<button type="button" class="btn btn-text btn-sm" data-act="activate">${icon('check')}设为当前</button>`}
    </div>
    <div class="ai-profile-fields">
      <div class="set-field"><label>服务名称</label><input class="inp" data-field="name" value="${esc(p.name || '')}" placeholder="例如 DeepSeek / 公司内网 API" spellcheck="false" autocomplete="off"></div>
      <div class="set-field"><label>Base URL</label><input class="inp" data-field="baseUrl" value="${esc(p.baseUrl || '')}" placeholder="https://api.deepseek.com/v1" spellcheck="false" autocomplete="off" autocapitalize="off"></div>
      <div class="set-field"><label>API Key <span style="font-weight:400">（加密后保存在本机，导出数据不含密钥）</span></label><input class="inp" data-field="apiKey" type="password" value="${esc(p.apiKey || '')}" placeholder="${p.apiKeyEnc && !p.apiKey ? '已加密保存，正在解锁…' : 'sk-…'}"${p.apiKeyEnc && !p.apiKey ? ' data-vault-locked="1"' : ''} spellcheck="false" autocomplete="off" autocapitalize="off"></div>
      <div class="set-field"><label>模型列表 <span style="font-weight:400">（每行一个，可在 Neo Assistant 顶部切换）</span></label><textarea class="inp" data-field="models" rows="2" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="deepseek-chat&#10;deepseek-reasoner">${esc(models.join('\n'))}</textarea></div>
      <div class="set-field"><label>支持深度思考的模型 <span style="font-weight:400">（每行一个；命中当前模型时 Neo Assistant 输入框会显示“深度思考”开关）</span></label><textarea class="inp" data-field="thinkingModels" rows="1" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="deepseek-reasoner">${esc((Array.isArray(p.thinkingModels) ? p.thinkingModels : []).join('\n'))}</textarea></div>
    </div>
    <div class="ai-model-chips">${models.map((m) => `<button type="button" class="mini-opt ${p.model === m ? 'active' : ''}" data-model="${esc(m)}">${esc(m)}</button>`).join('')}</div>
    <div class="ai-profile-actions">
      <button type="button" class="btn btn-tonal btn-sm" data-act="test">${icon('bolt')}测试连接</button>
      <button type="button" class="btn btn-text btn-sm" data-act="delete" style="color:var(--md-sys-color-error)">${icon('delete')}删除</button>
    </div>
    <div class="ai-profile-test" data-test-result></div>
  </div>`;
}

/* API service draft auto-save: mobile WebView may not fire `change` when the user switches apps or
   installs an update right after typing, which previously dropped a freshly entered API Key. */
let aiDraftFlush = null;
function flushAiDraftNow() {
  const fn = aiDraftFlush;
  if (typeof fn === 'function') {
    try { fn(); } catch (e) { console.warn('[WebNeo] draft flush failed', e); }
  }
  try { flushProviderDraftNow(); } catch (e) { console.warn('[WebNeo] provider draft flush failed', e); }
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushAiDraftNow);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushAiDraftNow(); });
}


/* ==========================================================================
   Model providers page (standalone): provider list + provider detail
   Matches the redesigned model configuration: list cards, dedicated detail
   screen, connection fields, model cards, pull models and bottom-right FAB.
   ========================================================================== */
const MP_PROVIDER_META = {
  deepseek: { mark: 'D', color: '#3B82F6', soft: '#DBEAFE', label: 'DeepSeek' },
  openai: { mark: 'O', color: '#10A37F', soft: '#D1FAE5', label: 'OpenAI' },
  qwen: { mark: '通', color: '#7C3AED', soft: '#EDE9FE', label: '通义千问' },
  custom: { mark: '自', color: '#6366F1', soft: '#E0E7FF', label: '自定义' },
};
const MP_CUSTOM_PALETTE = [
  { color: '#6366F1', soft: '#E0E7FF' },
  { color: '#0EA5E9', soft: '#E0F2FE' },
  { color: '#10B981', soft: '#D1FAE5' },
  { color: '#F59E0B', soft: '#FEF3C7' },
  { color: '#EC4899', soft: '#FCE7F3' },
  { color: '#8B5CF6', soft: '#EDE9FE' },
  { color: '#14B8A6', soft: '#CCFBF1' },
];
function mpHashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
let mpView = 'list';
let mpActiveId = '';
let mpListScroll = 0;
let mpDraftFlush = null;

function providerMeta(p) {
  const raw = p || {};
  let key = raw.provider && MP_PROVIDER_META[raw.provider] ? raw.provider : 'custom';
  const hay = `${raw.name || ''} ${raw.baseUrl || ''}`;
  if (key === 'custom' || !raw.provider) {
    if (/deepseek/i.test(hay)) key = 'deepseek';
    else if (/openai/i.test(hay)) key = 'openai';
    else if (/qwen|dashscope|通义|千问/i.test(hay)) key = 'qwen';
  }
  const meta = MP_PROVIDER_META[key];
  if (key === 'custom') {
    const nm = String(raw.name || '').trim();
    const ch = nm.charAt(0);
    const pal = MP_CUSTOM_PALETTE[mpHashString(nm || 'custom') % MP_CUSTOM_PALETTE.length];
    return { key, ...meta, ...pal, mark: ch ? ch.toUpperCase() : '自' };
  }
  return { key, ...meta, mark: meta.mark };
}

const MP_CONTEXT_PRESETS = [
  { k: 32, label: '32K' },
  { k: 128, label: '128K' },
  { k: 200, label: '200K' },
  { k: 256, label: '256K' },
  { k: 1000, label: '1M' },
  { k: 2000, label: '2M' },
];
const MP_EFFORT_OPTIONS = [
  { value: 'low', label: '低 · low' },
  { value: 'medium', label: '中 · medium' },
  { value: 'high', label: '高 · high' },
  { value: 'xhigh', label: '超高 · xhigh' },
  { value: 'max', label: '极限 · max' },
];
const MP_DEFAULT_CONTEXT_K = 128;

function mpContextLabel(k) {
  const n = Number(k) || MP_DEFAULT_CONTEXT_K;
  return (n >= 1000 && n % 1000 === 0) ? `${n / 1000}M` : `${n}K`;
}

function mpModelConfig(p, model) {
  const raw = p && p.modelConfigs && typeof p.modelConfigs === 'object' && !Array.isArray(p.modelConfigs) ? p.modelConfigs[model] : null;
  const legacyThink = !!(p && Array.isArray(p.thinkingModels) && p.thinkingModels.includes(model));
  const contextK = raw && Number.isFinite(Number(raw.contextK)) && Number(raw.contextK) > 0
    ? Math.max(1, Math.min(100000, Math.round(Number(raw.contextK))))
    : MP_DEFAULT_CONTEXT_K;
  let efforts = raw && Array.isArray(raw.reasoningEfforts)
    ? raw.reasoningEfforts.filter((x) => MP_EFFORT_OPTIONS.some((o) => o.value === x))
    : [];
  if (!efforts.length) efforts = MP_EFFORT_OPTIONS.map((o) => o.value);
  return {
    displayName: raw && raw.displayName ? String(raw.displayName).trim().slice(0, 80) : '',
    contextK,
    supportsImage: !!(raw && raw.supportsImage),
    supportsReasoning: raw && typeof raw.supportsReasoning === 'boolean' ? raw.supportsReasoning : legacyThink,
    reasoningEfforts: efforts,
  };
}

function mpModelDisplayName(p, model) {
  const cfg = mpModelConfig(p, model);
  return cfg.displayName || model;
}

function providerBaseRoot(baseUrl) {
  return String(baseUrl || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
}

function providerChatEndpoint(baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  return /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
}

function providerModelsEndpoint(baseUrl) {
  const root = providerBaseRoot(baseUrl);
  if (!root) return '';
  return /\/models$/i.test(root) ? root : `${root}/models`;
}

function mpAvatarHtml(p, cls = '') {
  const m = providerMeta(p);
  return `<span class="mp-avatar ${cls}" style="--mp-c:${m.color};--mp-soft:${m.soft}" aria-hidden="true">${esc(m.mark)}</span>`;
}

function providerPersist() {
  syncAiLegacyFields();
  saveSettings(state.settings);
  try { pluginHost?.pushState?.(); } catch { /* */ }
  try { window.__webneoAI?.updateHeader(); } catch { /* */ }
  updateAiProviderEntry();
}

function updateAiProviderEntry() {
  const desc = $('setProvidersDesc');
  const count = $('setProvidersCount');
  if (!desc && !count) return;
  const profiles = Array.isArray(state.settings?.ai?.profiles) ? state.settings.ai.profiles : [];
  const active = getActiveAiProfile(state.settings);
  if (desc) {
    desc.textContent = active
      ? `当前使用：${active.name || '未命名服务'} · ${active.model ? mpModelDisplayName(active, active.model) : '未选择模型'}`
      : '管理 API 服务与模型，支持拉取模型与深度思考开关';
  }
  if (count) count.textContent = profiles.length ? `${profiles.length} 个` : '';
}

function flushProviderDraftNow() {
  const fn = mpDraftFlush;
  if (typeof fn !== 'function') return;
  try { fn(); } catch (e) { console.warn('[WebNeo] provider draft flush failed', e); }
}

function providersVisible() {
  return !!$('providersPage')?.classList.contains('open');
}

function openProvidersPage(providerId = '') {
  const page = $('providersPage');
  if (!page) return;
  openOverlayPage(page);
  if (providerId) renderProviderDetail(providerId);
  else renderProviderList({ resetScroll: true });
}

function closeProvidersPage() {
  flushProviderDraftNow();
  mpDraftFlush = null;
  mpView = 'list';
  mpActiveId = '';
  const page = $('providersPage');
  if (page) closeOverlayPage(page);
  updateAiProviderEntry();
}

function providersHandleBack() {
  if (mpView === 'detail') {
    flushProviderDraftNow();
    mpDraftFlush = null;
    renderProviderList({ resetScroll: false });
    return;
  }
  closeProvidersPage();
}

function renderProviderList({ resetScroll = false } = {}) {
  const body = $('providersBody');
  const page = $('providersPage');
  if (!body || !page) return;
  mpView = 'list';
  mpActiveId = '';
  mpDraftFlush = null;
  const title = $('providersTitle');
  if (title) title.textContent = '模型提供商';
  const fab = $('providersAdd');
  if (fab) fab.hidden = false;
  const ai = state.settings.ai;
  if (!Array.isArray(ai.profiles)) ai.profiles = [];
  const profiles = ai.profiles;
  const activeId = getActiveAiProfile(state.settings)?.id || '';
  body.innerHTML = `
    <div class="mp-list-meta">已添加 · ${profiles.length}</div>
    ${profiles.length ? `<div class="mp-list">${profiles.map((p) => {
      const models = Array.isArray(p.models) && p.models.length ? p.models : (p.model ? [p.model] : []);
      const meta = providerMeta(p);
      const disabled = p.enabled === false;
      const curModel = p.model || models[0] || '';
      const sub = `${disabled ? '已停用 · ' : ''}${models.length} 个模型 · ${curModel ? mpModelDisplayName(p, curModel) : '未选择模型'}`;
      return `<button type="button" class="mp-card ${p.id === activeId ? 'active' : ''} ${disabled ? 'disabled' : ''}" data-provider-open="${esc(p.id)}">
        ${mpAvatarHtml(p, 'mp-card-avatar')}
        <span class="mp-card-text">
          <span class="mp-card-name">${esc(p.name || '未命名服务')}</span>
          <span class="mp-card-sub">${esc(sub)}</span>
        </span>
        <span class="mp-card-chev">${icon('chevron_right')}</span>
      </button>`;
    }).join('')}</div>` : `<div class="mp-empty-card">
      <div class="mp-empty-ic">${icon('memory')}</div>
      <div class="mp-empty-title">还没有模型提供商</div>
      <div class="mp-empty-desc">点击右下角的 + 添加 DeepSeek、OpenAI、通义千问或自定义 OpenAI 兼容服务。</div>
    </div>`}
    <div class="mp-list-foot">${icon('lock')}<span>API Key 使用 WebCrypto AES-GCM 加密后保存在本机，导出数据不含密钥。</span></div>`;
  body.querySelectorAll('[data-provider-open]').forEach((btn) => btn.addEventListener('click', () => {
    const id = btn.dataset.providerOpen;
    renderProviderDetail(id);
  }));
  const scroller = $('providersScroll');
  requestAnimationFrame(() => {
    if (!scroller) return;
    scroller.scrollTop = resetScroll ? 0 : mpListScroll;
  });
}

function providerModelsHtml(p) {
  const models = Array.isArray(p.models) ? p.models : [];
  if (!models.length) {
    return `<div class="mp-models-empty">还没有模型，点击「手动添加」或「拉取列表」获取模型。</div>`;
  }
  const meta = providerMeta(p);
  const defaultModel = p.model || models[0];
  return `<div class="mp-model-list">${models.map((m) => {
    const isDefault = m === defaultModel;
    const cfg = mpModelConfig(p, m);
    const label = cfg.displayName || m;
    const badges = [];
    if (isDefault) badges.push('<span class="mp-badge mp-badge-default">默认</span>');
    badges.push(`<span class="mp-badge mp-badge-meta">${esc(mpContextLabel(cfg.contextK))}</span>`);
    if (cfg.supportsReasoning) badges.push(`<span class="mp-badge mp-badge-think">推理 ${cfg.reasoningEfforts.length} 档</span>`);
    if (cfg.supportsImage) badges.push('<span class="mp-badge mp-badge-image">图片</span>');
    return `<div class="mp-model-card ${isDefault ? 'active' : ''}" data-model-card="${esc(m)}" role="button" tabindex="0" title="${esc(m)}">
      <span class="mp-model-ic" style="--mp-c:${meta.color};--mp-soft:${meta.soft}" aria-hidden="true">${esc(meta.mark)}</span>
      <span class="mp-model-main">
        <span class="mp-model-name">${esc(label)}</span>
        <span class="mp-model-badges">${badges.join('')}</span>
      </span>
      <button type="button" class="mp-model-star ${isDefault ? 'on' : ''}" data-model-star="${esc(m)}" aria-label="${isDefault ? '当前默认模型' : '设为默认模型'}" title="${isDefault ? '当前默认模型' : '设为默认模型'}">${icon(isDefault ? 'star.fill' : 'star')}</button>
    </div>`;
  }).join('')}</div>`;
}

function renderProviderDetail(id) {
  const page = $('providersPage');
  const body = $('providersBody');
  if (!page || !body) return;
  const p = (state.settings.ai.profiles || []).find((x) => x.id === id);
  if (!p) { renderProviderList({ resetScroll: true }); return; }
  if (mpView === 'list') {
    const listScroller = $('providersScroll');
    if (listScroller) mpListScroll = listScroller.scrollTop;
  }
  mpView = 'detail';
  mpActiveId = id;
  mpDraftFlush = null;
  const title = $('providersTitle');
  if (title) title.textContent = p.name || '未命名服务';
  const fab = $('providersAdd');
  if (fab) fab.hidden = true;
  const meta = providerMeta(p);
  const enabled = p.enabled !== false;
  const models = Array.isArray(p.models) ? p.models : (p.models = []);
  const endpoint = providerChatEndpoint(p.baseUrl) || '尚未填写接口地址';
  const keyLocked = !!(p.apiKeyEnc && !p.apiKey);
  body.innerHTML = `
    <div class="mp-detail-head">
      ${mpAvatarHtml(p, 'mp-detail-avatar')}
      <div class="mp-detail-status">
        <div class="mp-status-title" id="mpStatusTitle">${enabled ? '已启用' : '已停用'}</div>
        <div class="mp-status-sub" id="mpStatusSub">${models.length} 个模型</div>
      </div>
      <md-switch id="mpEnabled" class="mp-enabled-switch" ${enabled ? 'selected' : ''} aria-label="启用此提供商"></md-switch>
    </div>

    <div class="mp-section-label">连接</div>
    <div class="mp-connect-card">
      <label class="mp-field">
        <span class="mp-field-label">名称</span>
        <input class="mp-input" data-field="name" value="${esc(p.name || '')}" placeholder="例如 DeepSeek / 中转站" spellcheck="false" autocomplete="off">
      </label>
      <label class="mp-field">
        <span class="mp-field-label">接口地址</span>
        <input class="mp-input" data-field="baseUrl" value="${esc(p.baseUrl || '')}" placeholder="https://api.deepseek.com/v1" spellcheck="false" autocomplete="off" autocapitalize="off" inputmode="url">
      </label>
      <label class="mp-field">
        <span class="mp-field-label">API Key</span>
        <span class="mp-key-row">
          <input class="mp-input" data-field="apiKey" type="password" value="${esc(p.apiKey || '')}" placeholder="${keyLocked ? '已加密保存，正在解锁…' : 'sk-…'}"${keyLocked ? ' data-vault-locked="1"' : ''} spellcheck="false" autocomplete="off" autocapitalize="off">
          <button type="button" class="mp-key-eye" id="mpKeyEye" aria-label="显示或隐藏 API Key" title="显示或隐藏 API Key">${icon('visibility')}</button>
        </span>
      </label>
      <div class="mp-endpoint-row">
        <span class="mp-endpoint-text">请求将发送到 <code id="mpEndpoint">${esc(endpoint)}</code></span>
        <button type="button" class="mp-test-btn" id="mpTestBtn">${icon('bolt')}<span>测试连接</span></button>
      </div>
      <div class="mp-test-result" id="mpTestResult"></div>
    </div>

    <div class="mp-models-head">
      <div class="mp-section-label" id="mpModelCount">模型 · ${models.length}</div>
      <div class="mp-model-actions">
        <button type="button" class="mp-chip" id="mpAddModel">${icon('add')}<span>手动添加</span></button>
        <button type="button" class="mp-chip" id="mpPullModels">${icon('refresh')}<span>拉取列表</span></button>
      </div>
    </div>
    <div id="mpModelListHost">${providerModelsHtml(p)}</div>
    <div class="mp-models-hint">点击模型卡片可编辑模型设置（上下文长度、图片输入与推理档位）；星标表示当前默认模型。开启支持推理的模型会在 Neo Assistant 输入框显示“深度思考”开关。</div>

    <button type="button" class="mp-delete-btn" id="mpDeleteProvider">删除此提供商</button>
    <div class="mp-detail-foot">${icon('lock')}<span>API Key 仅保存在本机，导出备份时不会包含密钥。</span></div>`;

  const nameEl = body.querySelector('[data-field="name"]');
  const baseEl = body.querySelector('[data-field="baseUrl"]');
  const keyEl = body.querySelector('[data-field="apiKey"]');
  const testEl = body.querySelector('#mpTestResult');
  const endpointEl = body.querySelector('#mpEndpoint');
  let draftTimer = 0;

  const syncHeaderMeta = () => {
    const cur = (state.settings.ai.profiles || []).find((x) => x.id === id);
    if (!cur) return;
    const ms = Array.isArray(cur.models) ? cur.models : [];
    const st = body.querySelector('#mpStatusSub');
    if (st) st.textContent = `${ms.length} 个模型`;
    const mc = body.querySelector('#mpModelCount');
    if (mc) mc.textContent = `模型 · ${ms.length}`;
    const host = body.querySelector('#mpModelListHost');
    if (host) host.innerHTML = providerModelsHtml(cur);
    bindModelCardEvents();
    if (endpointEl) endpointEl.textContent = providerChatEndpoint(cur.baseUrl) || '尚未填写接口地址';
  };

  const readFields = () => {
    const cur = (state.settings.ai.profiles || []).find((x) => x.id === id);
    if (!cur) return null;
    const name = nameEl.value.trim();
    cur.name = name || '未命名服务';
    cur.baseUrl = baseEl.value.trim();
    const nextKey = keyEl.value.trim();
    if (!(keyEl.dataset.vaultLocked === '1' && !nextKey)) {
      if (!nextKey && cur.apiKey) {
        cur.apiKey = '';
        cur.apiKeyEnc = null;
        cur.apiKeyVault = undefined;
        clearProfileSecret(cur.id);
      } else {
        cur.apiKey = nextKey;
      }
      delete keyEl.dataset.vaultLocked;
    }
    providerPersist();
    if (title) title.textContent = cur.name;
    if (endpointEl) endpointEl.textContent = providerChatEndpoint(cur.baseUrl) || '尚未填写接口地址';
    return cur;
  };
  const flushFields = () => {
    if (draftTimer) { clearTimeout(draftTimer); draftTimer = 0; }
    if (!body.isConnected || mpView !== 'detail' || mpActiveId !== id) return null;
    return readFields();
  };
  mpDraftFlush = flushFields;
  [nameEl, baseEl, keyEl].forEach((el) => {
    el.addEventListener('change', () => { if (draftTimer) { clearTimeout(draftTimer); draftTimer = 0; } flushFields(); });
    el.addEventListener('input', () => {
      if (draftTimer) clearTimeout(draftTimer);
      draftTimer = setTimeout(() => { draftTimer = 0; flushFields(); }, 300);
    });
  });
  nameEl.addEventListener('input', () => { if (title) title.textContent = nameEl.value.trim() || '未命名服务'; });
  body.querySelector('#mpKeyEye')?.addEventListener('click', () => {
    const show = keyEl.type === 'password';
    keyEl.type = show ? 'text' : 'password';
    body.querySelector('#mpKeyEye')?.classList.toggle('on', show);
  });

  body.querySelector('#mpEnabled')?.addEventListener('change', (e) => {
    flushFields();
    const cur = (state.settings.ai.profiles || []).find((x) => x.id === id);
    if (!cur) return;
    cur.enabled = !!e.target.selected;
    if (cur.enabled === false && state.settings.ai.activeProfileId === id) {
      const alt = (state.settings.ai.profiles || []).find((x) => x.id !== id && x.enabled !== false);
      if (alt) state.settings.ai.activeProfileId = alt.id;
    }
    providerPersist();
    const st = body.querySelector('#mpStatusTitle');
    if (st) st.textContent = cur.enabled ? '已启用' : '已停用';
    toast(cur.enabled ? '已启用此提供商' : '已停用此提供商', { icon: cur.enabled ? 'check' : 'info', duration: 1400 });
  });

  body.querySelector('#mpTestBtn')?.addEventListener('click', async () => {
    const cur = flushFields();
    if (!cur) return;
    const btn = body.querySelector('#mpTestBtn');
    const label = btn?.querySelector('span');
    if (testEl) { testEl.className = 'mp-test-result'; testEl.textContent = '正在连接…'; }
    if (!String(cur.baseUrl || '').trim()) { if (testEl) { testEl.className = 'mp-test-result err'; testEl.textContent = '请先填写接口地址'; } return; }
    if (!cur.apiKey && !cur.apiKeyEnc) { if (testEl) { testEl.className = 'mp-test-result err'; testEl.textContent = '请先填写 API Key'; } return; }
    if (!cur.model) { if (testEl) { testEl.className = 'mp-test-result err'; testEl.textContent = '请先添加至少一个模型'; } return; }
    if (btn) btn.disabled = true;
    if (label) label.textContent = '测试中…';
    const t0 = performance.now();
    try {
      const r = await chatCompletion({
        baseUrl: cur.baseUrl, apiKey: cur.apiKey, model: cur.model,
        messages: [{ role: 'user', content: '回复两个字：你好' }],
        tools: null, temperature: 0, stream: false,
      });
      if (testEl) {
        testEl.className = 'mp-test-result ok';
        testEl.textContent = `连接成功 · ${Math.round(performance.now() - t0)}ms · ${cur.model} · 回复：${(r.content || '').trim().slice(0, 20) || '（空）'}`;
      }
    } catch (e) {
      if (testEl) { testEl.className = 'mp-test-result err'; testEl.textContent = e.message || '连接失败'; }
    } finally {
      if (btn) btn.disabled = false;
      if (label) label.textContent = '测试连接';
    }
  });

  body.querySelector('#mpAddModel')?.addEventListener('click', async () => {
    flushFields();
    const cur = (state.settings.ai.profiles || []).find((x) => x.id === id);
    if (!cur) return;
    const val = await promptDialog({
      title: '手动添加模型',
      label: '模型 ID',
      placeholder: '例如 deepseek-chat',
      hint: '填写服务端实际接受的模型名称，可一次输入多个并用逗号或换行分隔。',
      confirmText: '添加',
      validate: (v) => (!String(v || '').trim() ? '请输入模型 ID' : ''),
    });
    if (!val) return;
    const incoming = normalizeAiModels(val, '');
    if (!incoming.length) return;
    const existing = new Set(Array.isArray(cur.models) ? cur.models : []);
    const added = incoming.filter((m) => !existing.has(m));
    if (!added.length) { toast('这些模型已经在列表中', { duration: 1500 }); return; }
    cur.models = normalizeAiModels([...(cur.models || []), ...added], '');
    if (!cur.model || !cur.models.includes(cur.model)) cur.model = cur.models[0] || '';
    providerPersist();
    syncHeaderMeta();
    toast(`已添加 ${added.length} 个模型`, { icon: 'check', duration: 1400 });
  });

  body.querySelector('#mpPullModels')?.addEventListener('click', async () => {
    const cur = flushFields();
    if (!cur) return;
    const btn = body.querySelector('#mpPullModels');
    const label = btn?.querySelector('span');
    if (!cur.baseUrl) { if (testEl) { testEl.className = 'mp-test-result err'; testEl.textContent = '请先填写接口地址再拉取模型列表'; } return; }
    if (cur.apiKeyEnc && !cur.apiKey) { if (testEl) { testEl.className = 'mp-test-result err'; testEl.textContent = 'API Key 仍在解锁，请稍候再试'; } return; }
    if (btn) btn.disabled = true;
    if (label) label.textContent = '拉取中…';
    if (testEl) { testEl.className = 'mp-test-result'; testEl.textContent = '正在拉取模型列表…'; }
    try {
      const url = providerModelsEndpoint(cur.baseUrl);
      if (!url) throw new Error('请先填写接口地址');
      const headers = {};
      if (cur.apiKey) headers.Authorization = `Bearer ${cur.apiKey}`;
      const resp = await fetch(url, { method: 'GET', headers });
      if (!resp.ok) throw new Error(`拉取失败 · HTTP ${resp.status}`);
      const data = await resp.json();
      const rawList = Array.isArray(data?.data) ? data.data : (Array.isArray(data?.models) ? data.models : []);
      const ids = rawList.map((x) => (typeof x === 'string' ? x : x?.id || x?.name || '')).filter(Boolean);
      const list = normalizeAiModels(ids, '');
      if (!list.length) throw new Error('接口没有返回可用模型');
      const existing = new Set(Array.isArray(cur.models) ? cur.models : []);
      const added = list.filter((m) => !existing.has(m));
      cur.models = normalizeAiModels([...(cur.models || []), ...list], '');
      if (!cur.model || !cur.models.includes(cur.model)) cur.model = cur.models[0] || '';
      providerPersist();
      syncHeaderMeta();
      if (testEl) { testEl.className = 'mp-test-result ok'; testEl.textContent = `拉取成功 · 共 ${list.length} 个模型${added.length ? `，新增 ${added.length} 个` : '（均已存在）'}`; }
      toast(added.length ? `已拉取 ${list.length} 个模型，新增 ${added.length} 个` : `已拉取 ${list.length} 个模型（均已存在）`, { icon: 'check', duration: 1600 });
    } catch (e) {
      if (testEl) { testEl.className = 'mp-test-result err'; testEl.textContent = e.message || '拉取模型列表失败'; }
    } finally {
      if (btn) btn.disabled = false;
      if (label) label.textContent = '拉取列表';
    }
  });

  function bindModelCardEvents() {
    const host = body.querySelector('#mpModelListHost');
    if (!host) return;
    host.querySelectorAll('[data-model-star]').forEach((btn) => btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      flushFields();
      const cur = (state.settings.ai.profiles || []).find((x) => x.id === id);
      if (!cur) return;
      const model = btn.dataset.modelStar;
      if (!Array.isArray(cur.models) || !cur.models.includes(model)) return;
      cur.model = model;
      if (cur.enabled !== false) state.settings.ai.activeProfileId = cur.id;
      providerPersist();
      syncHeaderMeta();
      toast(`已将 ${mpModelDisplayName(cur, model)} 设为默认模型`, { icon: 'star', duration: 1500 });
    }));
    host.querySelectorAll('[data-model-card]').forEach((card) => {
      const openActions = () => { flushFields(); openProviderModelActions(id, card.dataset.modelCard); };
      card.addEventListener('click', openActions);
      card.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openActions(); } });
    });
  }
  bindModelCardEvents();

  body.querySelector('#mpDeleteProvider')?.addEventListener('click', async () => {
    flushProviderDraftNow();
    const cur = (state.settings.ai.profiles || []).find((x) => x.id === id);
    if (!cur) return;
    const ok = await confirmDialog({
      title: `删除「${cur.name}」？`,
      message: '该提供商的接口地址、模型列表和本机保存的 API Key 都会被删除。',
      confirmText: '删除', danger: true,
    });
    if (!ok) return;
    state.settings.ai.profiles = state.settings.ai.profiles.filter((x) => x.id !== id);
    clearProfileSecret(id);
    if (state.settings.ai.activeProfileId === id) {
      const next = (state.settings.ai.profiles || []).find((x) => x.enabled !== false) || state.settings.ai.profiles[0];
      state.settings.ai.activeProfileId = next?.id || '';
    }
    mpDraftFlush = null;
    providerPersist();
    renderProviderList({ resetScroll: true });
    toast('已删除提供商', { duration: 1400 });
  });
}

function openProviderModelActions(providerId, model) {
  const p = (state.settings.ai.profiles || []).find((x) => x.id === providerId);
  if (!p || !Array.isArray(p.models) || !p.models.includes(model)) return;
  const cfg = mpModelConfig(p, model);
  const activeEfforts = new Set(cfg.reasoningEfforts);
  const content = document.createElement('div');
  content.className = 'mps-form';
  content.innerHTML = `
    <label class="mps-field">
      <span class="mps-label">模型 ID</span>
      <input class="mps-input" id="mpsModelId" value="${esc(model)}" placeholder="例如 deepseek-chat" spellcheck="false" autocomplete="off" autocapitalize="off">
    </label>
    <label class="mps-field">
      <span class="mps-label">显示名称（可选）</span>
      <input class="mps-input" id="mpsDisplayName" value="${esc(cfg.displayName)}" placeholder="留空则显示模型 ID" spellcheck="false" autocomplete="off">
    </label>
    <div class="mps-field">
      <span class="mps-label">上下文长度</span>
      <div class="mps-chips" id="mpsContextChips">
        ${MP_CONTEXT_PRESETS.map((it) => `<button type="button" class="mps-chip ${cfg.contextK === it.k ? 'active' : ''}" data-context="${it.k}">${it.label}</button>`).join('')}
      </div>
      <div class="mps-context-row">
        <input class="mps-input" id="mpsContextK" type="number" inputmode="numeric" min="1" max="100000" step="1" value="${cfg.contextK}" aria-label="上下文长度（K tokens）">
        <span class="mps-suffix">K tokens</span>
      </div>
    </div>
    <div class="mps-switch-row">
      <div class="mps-switch-text">
        <div class="mps-switch-title">支持图片输入</div>
        <div class="mps-switch-desc">开启后可以给这个模型发送照片</div>
      </div>
      <md-switch id="mpsImage" ${cfg.supportsImage ? 'selected' : ''} aria-label="支持图片输入"></md-switch>
    </div>
    <div class="mps-switch-row">
      <div class="mps-switch-text">
        <div class="mps-switch-title">支持推理</div>
        <div class="mps-switch-desc">开启后可在对话中选择推理强度</div>
      </div>
      <md-switch id="mpsReasoning" ${cfg.supportsReasoning ? 'selected' : ''} aria-label="支持推理"></md-switch>
    </div>
    <div class="mps-efforts" id="mpsEfforts"${cfg.supportsReasoning ? '' : ' hidden'}>
      <span class="mps-label">可用档位</span>
      <div class="mps-chips mps-effort-chips" id="mpsEffortChips">
        ${MP_EFFORT_OPTIONS.map((it) => `<button type="button" class="mps-chip ${activeEfforts.has(it.value) ? 'active' : ''}" data-effort="${it.value}">${esc(it.label)}</button>`).join('')}
      </div>
    </div>
    <div class="mps-actions">
      <button type="button" class="mps-btn mps-btn-delete" id="mpsDelete">删除</button>
      <button type="button" class="mps-btn mps-btn-save" id="mpsSave">保存</button>
    </div>`;

  const sh = openSheet({ title: '模型设置', content, className: 'sheet-model-settings' });
  const idEl = content.querySelector('#mpsModelId');
  const nameEl = content.querySelector('#mpsDisplayName');
  const ctxEl = content.querySelector('#mpsContextK');
  const ctxChips = [...content.querySelectorAll('[data-context]')];
  const imageSwitch = content.querySelector('#mpsImage');
  const reasonSwitch = content.querySelector('#mpsReasoning');
  const effortsWrap = content.querySelector('#mpsEfforts');
  const effortChips = [...content.querySelectorAll('[data-effort]')];

  const syncCtxChips = () => {
    const k = Math.round(Number(ctxEl.value));
    ctxChips.forEach((chip) => chip.classList.toggle('active', Number(chip.dataset.context) === k));
  };
  ctxChips.forEach((chip) => chip.addEventListener('click', () => {
    ctxEl.value = chip.dataset.context;
    syncCtxChips();
  }));
  ctxEl.addEventListener('input', syncCtxChips);

  reasonSwitch.addEventListener('change', () => {
    const on = !!reasonSwitch.selected;
    effortsWrap.hidden = !on;
    if (on && !activeEfforts.size) {
      MP_EFFORT_OPTIONS.forEach((it) => activeEfforts.add(it.value));
      effortChips.forEach((c) => c.classList.add('active'));
    }
  });
  effortChips.forEach((chip) => chip.addEventListener('click', () => {
    const val = chip.dataset.effort;
    if (activeEfforts.has(val)) activeEfforts.delete(val); else activeEfforts.add(val);
    chip.classList.toggle('active', activeEfforts.has(val));
  }));

  content.querySelector('#mpsDelete').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: `删除模型「${mpModelDisplayName(p, model)}」？`, message: '该模型会从提供商模型列表中移除，其上下文与推理配置也会一并删除。', confirmText: '删除', danger: true });
    if (!ok) return;
    const cur = (state.settings.ai.profiles || []).find((x) => x.id === providerId);
    if (!cur) { sh.close(); return; }
    cur.models = (cur.models || []).filter((m) => m !== model);
    cur.thinkingModels = (cur.thinkingModels || []).filter((m) => m !== model);
    if (cur.modelConfigs && typeof cur.modelConfigs === 'object') delete cur.modelConfigs[model];
    if (cur.model === model) cur.model = cur.models[0] || '';
    providerPersist();
    sh.close();
    if (mpView === 'detail' && mpActiveId === providerId) renderProviderDetail(providerId);
    toast('已删除模型', { duration: 1400 });
  });

  content.querySelector('#mpsSave').addEventListener('click', () => {
    const cur = (state.settings.ai.profiles || []).find((x) => x.id === providerId);
    if (!cur) { sh.close(); return; }
    const newId = idEl.value.trim();
    if (!newId) { toast('请输入模型 ID', { type: 'error' }); idEl.focus(); return; }
    if (/[,\n，]/.test(newId)) { toast('模型 ID 不能包含逗号或换行', { type: 'error' }); idEl.focus(); return; }
    if (newId.length > 120) { toast('模型 ID 不能超过 120 个字符', { type: 'error' }); idEl.focus(); return; }
    if (newId !== model && (cur.models || []).includes(newId)) { toast('该模型 ID 已存在', { type: 'error' }); idEl.focus(); return; }
    const rawCtx = Number(ctxEl.value);
    if (!Number.isFinite(rawCtx) || rawCtx < 1 || rawCtx > 100000) { toast('上下文长度需在 1–100000 K tokens 之间', { type: 'error' }); ctxEl.focus(); return; }
    const contextK = Math.max(1, Math.min(100000, Math.round(rawCtx)));
    const supportsImage = !!imageSwitch.selected;
    const supportsReasoning = !!reasonSwitch.selected;
    const efforts = MP_EFFORT_OPTIONS.map((o) => o.value).filter((v) => activeEfforts.has(v));
    if (supportsReasoning && !efforts.length) { toast('请至少选择一个可用档位', { type: 'error' }); return; }
    const nextCfg = {
      displayName: nameEl.value.trim().slice(0, 80),
      contextK,
      supportsImage,
      supportsReasoning,
      reasoningEfforts: efforts.length ? efforts : MP_EFFORT_OPTIONS.map((o) => o.value),
    };
    if (newId !== model) {
      const idx = cur.models.indexOf(model);
      if (idx >= 0) cur.models[idx] = newId; else cur.models.push(newId);
      cur.models = normalizeAiModels(cur.models, '');
      cur.thinkingModels = (cur.thinkingModels || []).map((m) => (m === model ? newId : m));
      if (cur.model === model) cur.model = newId;
      if (cur.modelConfigs && typeof cur.modelConfigs === 'object') delete cur.modelConfigs[model];
    }
    if (!cur.modelConfigs || typeof cur.modelConfigs !== 'object' || Array.isArray(cur.modelConfigs)) cur.modelConfigs = {};
    cur.modelConfigs[newId] = nextCfg;
    const thinkSet = new Set(Array.isArray(cur.thinkingModels) ? cur.thinkingModels : []);
    if (supportsReasoning) thinkSet.add(newId); else thinkSet.delete(newId);
    cur.thinkingModels = normalizeAiModels([...thinkSet].filter((m) => cur.models.includes(m)), '');
    if (!cur.model || !cur.models.includes(cur.model)) cur.model = cur.models[0] || '';
    providerPersist();
    sh.close();
    if (mpView === 'detail' && mpActiveId === providerId) renderProviderDetail(providerId);
    toast('模型设置已保存', { icon: 'check', duration: 1500 });
  });
}

function openProviderPresetSheet() {
  const content = document.createElement('div');
  content.className = 'mp-preset-list';
  const items = [
    { id: 'deepseek', name: 'DeepSeek', desc: 'api.deepseek.com · 官方接口', color: '#3B82F6', mark: 'D' },
    { id: 'openai', name: 'OpenAI', desc: 'api.openai.com · 官方接口', color: '#10A37F', mark: 'O' },
    { id: 'qwen', name: '通义千问', desc: 'DashScope 兼容模式', color: '#7C3AED', mark: '通' },
    { id: 'custom', name: '自定义提供商', desc: '任意 OpenAI 兼容接口 / 本地 Ollama', color: '#6366F1', mark: '自' },
  ];
  content.innerHTML = items.map((it) => `<button type="button" class="mp-preset-row" data-mp-preset="${it.id}">
    <span class="mp-avatar mp-card-avatar" style="--mp-c:${it.color};--mp-soft:#EEF2FF" aria-hidden="true">${esc(it.mark)}</span>
    <span class="mp-card-text"><span class="mp-card-name">${esc(it.name)}</span><span class="mp-card-sub">${esc(it.desc)}</span></span>
    <span class="mp-card-chev">${icon('chevron_right')}</span>
  </button>`).join('');
  const sh = openSheet({ title: '添加提供商', subtitle: '选择预设快速开始，稍后可在详情页修改接口地址与模型', content });
  content.querySelectorAll('[data-mp-preset]').forEach((btn) => btn.addEventListener('click', () => {
    const preset = AI_PROVIDERS.find((x) => x.id === btn.dataset.mpPreset);
    if (!preset) return;
    flushProviderDraftNow();
    const ai = state.settings.ai;
    if (!Array.isArray(ai.profiles)) ai.profiles = [];
    const models = preset.model ? [preset.model] : [];
    const prof = {
      id: uid('api'),
      name: preset.id === 'custom' ? '自定义提供商' : preset.name,
      provider: preset.id,
      baseUrl: preset.baseUrl || '',
      apiKey: '', apiKeyEnc: null,
      model: models[0] || '', models, thinkingModels: [],
      enabled: true,
    };
    ai.profiles.push(prof);
    ai.activeProfileId = prof.id;
    providerPersist();
    sh.close();
    renderProviderDetail(prof.id);
    const scroller = $('providersScroll');
    if (scroller) scroller.scrollTop = 0;
    setTimeout(() => {
      const keyInput = $('providersBody')?.querySelector('[data-field="apiKey"]');
      const baseInput = $('providersBody')?.querySelector('[data-field="baseUrl"]');
      if (!prof.baseUrl) baseInput?.focus();
      else keyInput?.focus();
    }, 260);
    toast(`已添加 ${prof.name}`, { icon: 'check', duration: 1400 });
  }));
}

function initProvidersPage() {
  const page = $('providersPage');
  if (!page) return;
  const back = $('providersBack');
  if (back) { back.innerHTML = icon('arrow_back'); back.addEventListener('click', providersHandleBack); }
  const fab = $('providersAdd');
  if (fab) { fab.innerHTML = icon('add'); fab.addEventListener('click', openProviderPresetSheet); }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && page.classList.contains('open')) {
      e.preventDefault();
      providersHandleBack();
    }
  });
}

function renderAiSettingsPanel(body, persist) {
  const host = body.querySelector('#setAiSection');
  if (!host) return;
  if (typeof host._cancelDrafts === 'function') { try { host._cancelDrafts(); } catch { /* */ } }
  aiDraftFlush = null;
  const ai = state.settings.ai;
  if (!Array.isArray(ai.profiles)) ai.profiles = [];
  if (!ai.tools || typeof ai.tools !== 'object' || Array.isArray(ai.tools)) ai.tools = {};
  const profiles = ai.profiles;
  const activeId = getActiveAiProfile(state.settings)?.id || '';
  const aiTier = ai.harnessTier === 'frugal' ? 'frugal' : 'normal';
  ai.engine = 'harness';
  const qzBudget = Math.max(1500, Math.min(6000, Number(ai.quickzoneBudget) || 3200));
  const qzOptions = [...new Set([2000, 3200, 4800, qzBudget])].sort((a, b) => a - b);
  host.innerHTML = `
    <div class="set-row">
      <div class="set-text"><div class="set-label">Agent 模式</div><div class="set-desc">允许 Neo Assistant 调用已启用的 Toolcall 工具读写项目、打包与访问网络</div></div>
      <div class="set-control"><md-switch id="setAiAgent" ${(ai.permissionMode ? ai.permissionMode !== 'chat' : !!ai.agent) ? 'selected' : ''}></md-switch></div>
    </div>
    <div class="set-subhead">
      <div class="set-label">Harness 引擎档位</div>
      <div class="set-desc">统一的 Harness 引擎：正常档面向复杂任务与长文件（默认），节俭档面向快修、解释与简单只读；两档共用同一套安全与文本回退机制</div>
    </div>
    <div class="ai-engine-grid">
      <button type="button" class="ai-engine-card ${aiTier === 'normal' ? 'active' : ''}" data-ai-tier="normal" aria-pressed="${aiTier === 'normal'}">
        <div class="ai-engine-title"><span class="ai-engine-name">Harness · 正常档</span><span class="ai-engine-tag">默认 · 完整能力</span></div>
        <div class="ai-engine-desc">每轮发送完整 Toolcall JSON，保留完整历史与工具结果；沿用旧输出上限，长文件与长写入直接完整写；轮次上限可放宽。</div>
      </button>
      <button type="button" class="ai-engine-card ${aiTier === 'frugal' ? 'active' : ''}" data-ai-tier="frugal" aria-pressed="${aiTier === 'frugal'}">
        <div class="ai-engine-title"><span class="ai-engine-name">Harness · 节俭档</span><span class="ai-engine-tag subtle">低 Token</span></div>
        <div class="ai-engine-desc">单个 <code class="inline-code">qz_tool</code> 入口、紧凑提示词、低输出上限（1200）、旧结果摘要与只读缓存、6 轮 / 12 次上限；触顶可继续或切正常档，截断绝不写半截文件。</div>
      </button>
    </div>
    <div class="set-row ai-qz-budget" id="qzBudgetRow"${aiTier === 'frugal' ? '' : ' hidden'}>
      <div class="set-text"><div class="set-label">节俭档上下文预算</div><div class="set-desc">节俭档估算 Token 超过预算时自动压缩较早对话；越低越省 Token</div></div>
      <div class="set-control">${md3SelectHtml({ id: 'setQzBudget', className: 'qz-select', value: String(qzBudget), options: qzOptions.map((v) => ({ value: String(v), label: `${v} tokens` })) })}</div>
    </div>
    <button type="button" class="set-link-btn ai-tools-entry" id="setToolsOpen">
      <span class="set-text">
        <span class="set-label">Toolcall 工具</span>
        <span class="set-desc">打开独立界面管理 Neo Assistant 可调用的全部工具（项目、打包、网络与插件）</span>
      </span>
      <span class="set-control">${icon('chevron_right')}</span>
    </button>
    <div class="set-subhead">
      <div class="set-label">API 服务与模型</div>
      <div class="set-desc">可以添加多个不同 API 服务和模型，在 Neo Assistant 顶部随时切换；所有接口都按 OpenAI 兼容格式调用</div>
    </div>
    <button type="button" class="set-link-btn ai-tools-entry ai-provider-entry" id="setProvidersOpen">
      <span class="set-text">
        <span class="set-label">模型提供商</span>
        <span class="set-desc" id="setProvidersDesc">${profiles.length && activeId ? `当前使用：${esc(getActiveAiProfile(state.settings).name || '未命名服务')} · ${esc(getActiveAiProfile(state.settings).model || '未选择模型')}` : '管理 API 服务与模型，支持拉取模型与深度思考开关'}</span>
      </span>
      <span class="set-control"><span class="mp-entry-count" id="setProvidersCount">${profiles.length ? `${profiles.length} 个` : ''}</span>${icon('chevron_right')}</span>
    </button>
    <div class="hint-box" style="margin-top:12px">${icon('info')}<span>API Key 使用 WebCrypto AES-GCM 加密后保存在本机，导出数据不含密钥。开启 Agent 模式后，项目内对话只能修改当前项目；<b>首页的全局对话不绑定项目，可以直接管理任意项目</b>，但每次写入 / 删除仍会先弹窗确认。Toolcall 工具可在上方独立界面中逐个开关；<b>Harness 正常档</b>发送完整 Toolcall JSON，<b>节俭档</b>则会把启用工具压缩成单个 <code class="inline-code">qz_tool</code> 入口再发送给模型。</span></div>`;

  host.querySelector('#setAiAgent')?.addEventListener('change', (e) => {
    flushAiDraftNow();
    ai.agent = !!e.target.selected;
    if (ai.agent) {
      if (!['ask', 'auto'].includes(ai.permissionMode)) ai.permissionMode = 'ask';
    } else {
      ai.permissionMode = 'chat';
    }
    persist();
    window.__webneoAI?.updateHeader();
    toast(ai.agent ? `Agent 模式已开启：${ai.permissionMode === 'auto' ? '自动审批' : '按需询问'}` : 'Agent 模式已关闭：对话模式', { duration: 1400 });
  });

  host.querySelectorAll('[data-ai-tier]').forEach((btn) => btn.addEventListener('click', () => {
    flushAiDraftNow();
    const next = btn.dataset.aiTier === 'frugal' ? 'frugal' : 'normal';
    const current = ai.harnessTier === 'frugal' ? 'frugal' : 'normal';
    if (current === next) return;
    ai.harnessTier = next;
    ai.engine = 'harness';
    persist();
    renderAiSettingsPanel(body, persist);
    window.__webneoAI?.updateHeader();
    toast(next === 'frugal' ? '已切换到 Harness 节俭档（低 Token）' : '已切换到 Harness 正常档', { icon: 'bolt', duration: 1600 });
  }));

  host.querySelector('#setQzBudget')?.addEventListener('change', (e) => {
    ai.quickzoneBudget = Math.max(1500, Math.min(6000, parseInt(e.target.value, 10) || 3200));
    persist();
    window.__webneoAI?.updateHeader();
    toast(`节俭档上下文预算已设为 ${ai.quickzoneBudget} tokens`, { icon: 'bolt', duration: 1400 });
  });

  host.querySelector('#setProvidersOpen')?.addEventListener('click', () => {
    flushAiDraftNow();
    openProvidersPage();
  });
  host.querySelector('#setToolsOpen')?.addEventListener('click', () => openToolsPage());
}

const FALLBACK_CUSTOM_THEME = {
  'vs-dark': 'VS Dark',
  'vs': 'VS Light',
  'hc-black': '高对比黑',
  'hc-light': '高对比浅',
};

/** 把用户导入的 JSON 规范化为 Monaco 自定义主题；失败时抛出可读错误。 */
function normalizeImportedTheme(raw, filename = '') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('JSON 根节点必须是对象');
  const rawBase = String(raw.base || raw.type || '').toLowerCase();
  const baseMap = {
    'vs-dark': 'vs-dark', dark: 'vs-dark', 'dark-plus': 'vs-dark',
    'vs': 'vs', light: 'vs', 'light-plus': 'vs',
    'hc-black': 'hc-black', 'high-contrast': 'hc-black',
    'hc-light': 'hc-light',
  };
  let base = baseMap[rawBase];
  const rawColors = raw.colors && typeof raw.colors === 'object' && !Array.isArray(raw.colors) ? raw.colors : {};
  // 没写 base 时按编辑器背景色推断明暗
  if (!base) {
    const bg = String(rawColors['editor.background'] || '').trim();
    let dark = true;
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(bg);
    if (m) {
      let h = m[1];
      if (h.length === 3) h = h.split('').map((c) => c + c).join('');
      const lum = 0.2126 * parseInt(h.slice(0, 2), 16) + 0.7152 * parseInt(h.slice(2, 4), 16) + 0.0722 * parseInt(h.slice(4, 6), 16);
      dark = lum < 128;
    }
    base = dark ? 'vs-dark' : 'vs';
  }
  const okColor = (v) => /^(#[0-9a-fA-F]{3,8}|rgba?\([\d.,\s%]+\)|hsla?\([\d.,\s%deg]+\)|transparent)$/.test(String(v || '').trim());
  const rules = Array.isArray(raw.rules) ? raw.rules.filter((r) => r && typeof r === 'object').slice(0, 600).map((r) => {
    const out = { token: String(r.token || '').slice(0, 120) };
    if (r.foreground !== undefined) {
      let fg = String(r.foreground || '').trim().replace(/^#/, '');
      if (/^[0-9a-fA-F]{3}$/.test(fg)) fg = fg.split('').map((c) => c + c).join('');
      if (/^[0-9a-fA-F]{6,8}$/.test(fg)) out.foreground = fg.toLowerCase();
    }
    if (r.background !== undefined) {
      let bg = String(r.background || '').trim().replace(/^#/, '');
      if (/^[0-9a-fA-F]{3}$/.test(bg)) bg = bg.split('').map((c) => c + c).join('');
      if (/^[0-9a-fA-F]{6,8}$/.test(bg)) out.background = bg.toLowerCase();
    }
    if (r.fontStyle !== undefined) {
      const fs = String(r.fontStyle || '').toLowerCase().split(/\s+/).filter((x) => ['italic', 'bold', 'underline', 'strikethrough'].includes(x));
      out.fontStyle = fs.join(' ');
    }
    return out;
  }).filter((r) => r.token) : [];
  const colors = {};
  for (const [k, v] of Object.entries(rawColors).slice(0, 800)) {
    const key = String(k || '').trim();
    if (!key) continue;
    if (okColor(v)) colors[key] = String(v).trim();
  }
  if (!rules.length && !Object.keys(colors).length) throw new Error('缺少有效的 rules 或 colors（需要 Monaco 主题 JSON）');
  const name = String(raw.name || filename.replace(/\.json$/i, '') || '自定义主题').trim().slice(0, 40) || '自定义主题';
  return {
    id: 'custom-' + uid(),
    name,
    base,
    inherit: raw.inherit !== false,
    rules,
    colors,
  };
}

/** Unified Material 3 select (material-web md-outlined-select). No native MD2 select UI. */
function md3SelectOptionsHtml(options, selected) {
  const list = Array.isArray(options) ? options : Object.entries(options || {});
  const cur = selected === undefined || selected === null ? '' : String(selected);
  return list.map((o) => {
    const val = String(Array.isArray(o) ? o[0] : (o && o.value !== undefined ? o.value : ''));
    const label = String(Array.isArray(o) ? o[1] : (o && o.label !== undefined ? o.label : val));
    return `<md-select-option value="${esc(val)}"${val === cur ? ' selected' : ''}><div slot="headline">${esc(label)}</div></md-select-option>`;
  }).join('');
}

function md3SelectHtml({ id = '', className = '', value = '', options = [], attrs = '' } = {}) {
  const cur = value === undefined || value === null ? '' : String(value);
  return `<md-outlined-select${id ? ` id="${esc(id)}"` : ''} class="md3-select ${className}" value="${esc(cur)}" ${attrs}>${md3SelectOptionsHtml(options, cur)}</md-outlined-select>`;
}

function editorThemeOptionsHtml(selected) {
  const s = state.settings;
  const cur = selected || 'auto';
  const opts = BUILTIN_THEMES.map((t) => ({ value: t.id, label: t.name }));
  for (const t of s.editorThemes || []) opts.push({ value: t.id, label: `自定义 · ${t.name}` });
  return md3SelectOptionsHtml(opts, cur);
}

function highlightThemeLabel(themeId) {
  const id = themeId || 'auto';
  if (id === 'auto') return '跟随应用明暗';
  const b = BUILTIN_THEMES.find((t) => t.id === id);
  if (b) return b.name;
  const c = (state.settings.editorThemes || []).find((t) => t.id === id);
  return c ? `自定义 · ${c.name}` : id;
}

function highlightPreviewHtml() {
  const s = state.settings;
  const dark = isDarkMode(s.themeMode);
  const pal = editorPreviewPalette(s.editorTheme || 'auto', s.editorThemes || [], dark);
  const vars = `--code-bg:${pal.background};--code-fg:${pal.foreground};--code-border:${pal.border};`
    + `--tok-comment:${pal.tokens.comment};--tok-string:${pal.tokens.string};--tok-keyword:${pal.tokens.keyword};`
    + `--tok-number:${pal.tokens.number};--tok-attr:${pal.tokens.attr};--tok-literal:${pal.tokens.literal};`
    + `--tok-comment-style:${pal.styles.comment || 'normal'};--tok-attr-style:${pal.styles.attr || 'normal'};`;
  return `<div class="hl-preview" id="setHighlightPreview" style="${esc(vars)}">
    <div class="hl-preview-head">
      <span class="hl-preview-title">实时语法预览</span>
      <span class="hl-preview-theme">${esc(highlightThemeLabel(s.editorTheme || 'auto'))}</span>
    </div>
    <pre class="hl-preview-code"><span class="tok-comment">// 切换主题后，这里的语法着色会实时更新</span>
<span class="tok-keyword">const</span> <span class="tok-attr">theme</span> = <span class="tok-string">'WebNeo'</span>;
<span class="tok-keyword">function</span> <span class="tok-literal">greet</span>(<span class="tok-attr">name</span>) {
  <span class="tok-keyword">return</span> <span class="tok-string">'Hello, '</span> + <span class="tok-attr">name</span> + <span class="tok-string">'!'</span>;
}
<span class="tok-comment">/* 数字、属性与字符串 */</span>
<span class="tok-keyword">let</span> <span class="tok-attr">count</span> = <span class="tok-number">42</span>;</pre>
  </div>`;
}

function refreshHighlightPreview() {
  const el = document.getElementById('setHighlightPreview');
  if (!el) return;
  el.outerHTML = highlightPreviewHtml();
}

function editorFontOptionsHtml(selected) {
  const cur = resolveEditorFontId(selected);
  return md3SelectOptionsHtml(EDITOR_FONTS.map((f) => ({ value: f.id, label: f.custom ? `自定义 · ${f.name}` : f.name })), cur);
}

function customFontListHtml() {
  const list = state.settings.editorFonts || [];
  if (!list.length) return '<div class="theme-empty">还没有导入自定义字体</div>';
  return list.map((f) => {
    const active = state.settings.fontFamily === f.id;
    return `<div class="theme-item${active ? ' font-item-active' : ''}" data-font-id="${esc(f.id)}">
      <span class="theme-swatch font-swatch" style="font-family:'${esc(f.family)}'">Aa</span>
      <span class="theme-item-text">
        <span class="theme-item-name">${esc(f.name)}${active ? ' · 使用中' : ''}</span>
        <span class="theme-item-meta">${esc(String(f.format || '').toUpperCase())} · ${esc(formatBytes(f.size || 0))}${f.fileName ? ' · ' + esc(f.fileName) : ''}</span>
      </span>
      <button class="icon-btn sm theme-del" data-del-font="${esc(f.id)}" aria-label="删除自定义字体" title="删除自定义字体">${icon('delete')}</button>
    </div>`;
  }).join('');
}

function customThemeListHtml() {
  const list = state.settings.editorThemes || [];
  if (!list.length) return '<div class="theme-empty">还没有导入自定义主题</div>';
  return list.map((t) => {
    const bg = (t.colors && t.colors['editor.background']) || '#0a1a2b';
    const fg = (t.colors && t.colors['editor.foreground']) || '#dbe6f5';
    return `<div class="theme-item" data-theme-id="${esc(t.id)}">
      <span class="theme-swatch" style="background:${esc(bg)};color:${esc(fg)}">Aa</span>
      <span class="theme-item-text">
        <span class="theme-item-name">${esc(t.name)}</span>
        <span class="theme-item-meta">${esc(FALLBACK_CUSTOM_THEME[t.base] || t.base || 'VS Dark')} · ${(t.rules || []).length} 条规则 · ${Object.keys(t.colors || {}).length} 个颜色</span>
      </span>
      <button class="icon-btn sm theme-del" data-del-theme="${esc(t.id)}" aria-label="删除自定义主题" title="删除自定义主题">${icon('delete')}</button>
    </div>`;
  }).join('');
}

const SETTINGS_HUB_GROUPS = [
  {
    label: '界面',
    items: [
      { id: 'appearance', title: '外观', desc: '主题模式、动态配色与明暗外观', icon: 'palette', sections: ['setAppearance'], keywords: '外观 主题 颜色 深色 浅色 暗色 亮色 自动 跟随系统 种子颜色 配色 material you' },
      { id: 'preview', title: '预览', desc: '自动刷新预览与预览窗口行为', icon: 'preview', sections: ['setPreview'], keywords: '预览 自动刷新 刷新 窗口 保存' },
    ],
  },
  {
    label: '编辑',
    items: [
      { id: 'editor', title: '编辑器', desc: '字体、字号、缩进、Minimap 与自动保存', icon: 'edit_note', sections: ['setEditor'], keywords: '编辑器 字体 字号 代码字体 jetbrains mono 自定义字体 导入字体 ttf otf woff woff2 缩进 tab 换行 自动换行 minimap 缩略图 自动保存 间隔' },
      { id: 'highlight', title: '语法高亮', desc: 'Monaco 主题、配色 JSON 与自定义主题', icon: 'format_paint', sections: ['setHighlight'], keywords: '语法 高亮 主题 monaco vs code 配色 json 自定义主题 导入 代码着色' },
    ],
  },
  {
    label: '智能',
    items: [
      { id: 'ai', title: 'Neo Assistant', desc: 'API 服务、模型、Agent 与 Harness 引擎', icon: 'psychology', sections: ['setAI'], keywords: 'neo assistant ai api key 密钥 服务 模型 deepseek openai qwen 通义 千问 agent 模式 harness 正常档 节俭档 工具 toolcall token' },
    ],
  },
  {
    label: '数据与关于',
    items: [
      { id: 'data', title: '数据', desc: '导出备份与清空全部数据', icon: 'inventory_2', sections: ['setData'], keywords: '数据 导出 备份 导入 清空 删除 重置' },
      { id: 'credits', title: '致谢', desc: '开源项目、图标与设计资源', icon: 'emoji_events', sections: ['setCredits'], keywords: '致谢 感谢 开源 项目 图标 设计 资源 协议 license' },
      { id: 'about', title: '关于', desc: '版本信息与 WebNeo 项目介绍', icon: 'info', sections: ['setAbout'], keywords: '关于 版本 webneo beta 信息 项目 简介' },
    ],
  },
];

function settingsHubHtml() {
  return `<div class="settings-hub" id="settingsHub">
    <label class="settings-search" for="settingsSearchInput">
      <span class="settings-search-icon">${icon('search')}</span>
      <input id="settingsSearchInput" type="search" placeholder="搜索全部设置" autocomplete="off" autocapitalize="off" spellcheck="false">
      <button type="button" class="settings-search-clear" id="settingsSearchClear" aria-label="清空搜索" hidden>${icon('close')}</button>
    </label>
    <div class="settings-hub-groups" id="settingsHubGroups">
      ${SETTINGS_HUB_GROUPS.map((g) => `<section class="settings-hub-group" data-group="${esc(g.label)}">
        <h2 class="settings-group-label">${esc(g.label)}</h2>
        <div class="settings-hub-card">
          ${g.items.map((it) => `<button type="button" class="settings-hub-item" data-settings-target="${esc(it.id)}" data-search="${esc((`${it.title} ${it.desc} ${g.label} ${it.keywords || ''}`).toLowerCase())}">
            <span class="settings-hub-icon">${icon(it.icon)}</span>
            <span class="settings-hub-text">
              <span class="settings-hub-title">${esc(it.title)}</span>
              <span class="settings-hub-desc">${esc(it.desc)}</span>
            </span>
            <span class="settings-hub-chevron">${icon('chevron_right')}</span>
          </button>`).join('')}
        </div>
      </section>`).join('')}
    </div>
    <div class="settings-search-empty" id="settingsSearchEmpty" hidden>
      <span class="settings-search-empty-icon">${icon('search')}</span>
      <span class="settings-search-empty-title">没有找到相关设置</span>
      <span class="settings-search-empty-desc">换一个关键词试试，例如“字体”“主题”或“API”</span>
    </div>
  </div>`;
}

function findSettingsCategory(id) {
  for (const g of SETTINGS_HUB_GROUPS) {
    const item = g.items.find((it) => it.id === id);
    if (item) return item;
  }
  return null;
}

function openSettingsCategory(id) {
  const cat = findSettingsCategory(id);
  const page = $('settingsPage');
  if (!cat || !page) return;
  flushAiDraftNow();
  const hub = $('settingsHub');
  const detail = $('settingsDetail');
  if (!hub || !detail) return;
  hub.hidden = true;
  detail.hidden = false;
  page.classList.add('in-detail');
  page.dataset.settingsCategory = cat.id;
  detail.querySelectorAll('.settings-detail-section').forEach((sec) => {
    sec.hidden = !cat.sections.includes(sec.id);
  });
  const title = $('settingsTitle');
  const sub = $('settingsSub');
  if (title) title.textContent = cat.title;
  if (sub) sub.textContent = cat.desc;
  const scroller = $('settingsScroll');
  if (scroller) scroller.scrollTop = 0;
  if (cat.id === 'ai') {
    // keep the API profile cards in sync with the current settings state
    const body = $('settingsInner');
    if (body && body.querySelector('#setAiSection')?.children.length === 0) {
      // normally already rendered with the settings page; nothing to do here
    }
  }
}

function showSettingsHub() {
  const page = $('settingsPage');
  if (!page) return;
  flushAiDraftNow();
  const hub = $('settingsHub');
  const detail = $('settingsDetail');
  if (hub) hub.hidden = false;
  if (detail) detail.hidden = true;
  page.classList.remove('in-detail');
  delete page.dataset.settingsCategory;
  const title = $('settingsTitle');
  const sub = $('settingsSub');
  if (title) title.textContent = '设置';
  if (sub) sub.textContent = '外观、编辑器、预览、AI 服务与数据';
  const scroller = $('settingsScroll');
  if (scroller) scroller.scrollTop = 0;
}

function settingsHandleBack() {
  const page = $('settingsPage');
  if (!page) return;
  if (page.classList.contains('in-detail')) { showSettingsHub(); return; }
  closeSettingsPage();
}

function openSettingsPage(section) {
  flushAiDraftNow();
  const page = $('settingsPage');
  if (!page) return;
  const s = state.settings;
  if (!Array.isArray(s.editorThemes)) s.editorThemes = [];
  if (!Array.isArray(s.editorFonts)) s.editorFonts = [];
  registerCustomEditorFonts(s.editorFonts);
  if (!s.editorTheme) s.editorTheme = 'auto';
  s.fontFamily = resolveEditorFontId(s.fontFamily);
  if (s.minimap !== 'on' && s.minimap !== 'off') s.minimap = 'off';
  if (!AUTO_SAVE_INTERVALS.includes(Number(s.autoSaveInterval))) s.autoSaveInterval = 60;
  const inner = $('settingsInner');
  inner.innerHTML = `${settingsHubHtml()}
    <div class="settings-detail" id="settingsDetail" hidden>
    <section class="set-card set-group settings-detail-section" id="setAppearance">
      <div class="set-group-title">外观 · MATERIAL YOU 动态配色</div>
      <div class="set-row">
        <div class="set-text"><div class="set-label">主题模式</div><div class="set-desc">深色、浅色或跟随系统</div></div>
        <div class="set-control"><div class="mini-seg" id="setThemeMode">
          <button class="mini-opt ${s.themeMode === 'light' ? 'active' : ''}" data-v="light">浅色</button>
          <button class="mini-opt ${s.themeMode === 'dark' ? 'active' : ''}" data-v="dark">深色</button>
          <button class="mini-opt ${s.themeMode === 'system' ? 'active' : ''}" data-v="system">自动</button>
        </div></div>
      </div>
      <div class="set-row" style="align-items:flex-start;flex-direction:column;gap:6px">
        <div class="set-text"><div class="set-label">主题色（种子颜色）</div><div class="set-desc">整套 MD3 色彩令牌会根据它自动生成</div></div>
        <div class="swatches">
          ${SEED_SWATCHES.map((c) => `<button class="swatch ${s.seedColor.toLowerCase() === c.toLowerCase() ? 'active' : ''}" data-seed="${c}" style="--sw:${c}" aria-label="主题色 ${c}"></button>`).join('')}
          <label class="swatch-custom" title="自定义颜色">${icon('palette')}<input type="color" id="setSeedCustom" value="${esc(s.seedColor)}"></label>
        </div>
      </div>
    </section>

    <section class="set-card set-group settings-detail-section" id="setHighlight">
      <div class="set-group-title">语法高亮</div>
      <div class="set-row set-row-stack">
        <div class="set-text"><div class="set-label">当前语法样式</div><div class="set-desc">当前主题的实际代码着色效果，切换主题后实时更新</div></div>
        ${highlightPreviewHtml()}
      </div>
      <div class="set-row set-row-stack">
        <div class="set-text"><div class="set-label">语法高亮主题</div><div class="set-desc">Monaco 编辑器的着色方案；可导入自定义 JSON 主题</div></div>
        <div class="set-control set-control-full"><md-outlined-select class="md3-select set-select" id="setHighlightTheme">${editorThemeOptionsHtml(s.editorTheme)}</md-outlined-select></div>
      </div>
      <div class="set-row set-row-stack">
        <div class="theme-actions">
          <button class="btn btn-tonal btn-sm" id="setThemeImport">${icon('upload')}导入主题 JSON</button>
          <span class="theme-import-note">支持 Monaco 主题格式（base / rules / colors）</span>
        </div>
        <input type="file" id="themeFileInput" accept=".json,application/json" hidden>
        <details class="theme-example" id="setThemeExample">
          <summary class="theme-example-summary">${icon('description')}<span>配色JSON文件示例</span>${icon('expand_more')}</summary>
          <div class="theme-example-body">
            <p class="theme-example-hint">保存为 <code class="inline-code">my-theme.json</code> 后点击「导入主题 JSON」即可使用。<code class="inline-code">base</code> 可选 vs-dark / vs / hc-black / hc-light，<code class="inline-code">rules</code> 与 <code class="inline-code">colors</code> 使用 Monaco 主题格式。</p>
            <pre class="theme-example-code">{
  "name": "My Ocean Theme",
  "base": "vs-dark",
  "inherit": true,
  "rules": [
    { "token": "comment", "foreground": "5c7a99", "fontStyle": "italic" },
    { "token": "keyword", "foreground": "4fc3f7" },
    { "token": "string", "foreground": "9ccc65" },
    { "token": "number", "foreground": "ffb74d" }
  ],
  "colors": {
    "editor.background": "#0b1c2e",
    "editor.foreground": "#d6e4f0",
    "editor.lineHighlightBackground": "#12263d",
    "editor.selectionBackground": "#1e4a73"
  }
}</pre>
          </div>
        </details>
        <div class="theme-list" id="setThemeCustomList">${customThemeListHtml()}</div>
      </div>
    </section>

    <section class="set-card set-group settings-detail-section" id="setEditor">
      <div class="set-group-title">编辑器</div>
      <div class="set-row set-row-stack">
        <div class="set-text"><div class="set-label">字体</div><div class="set-desc">编辑器代码字体，默认 JetBrains Mono Regular；仅作为本机编辑器偏好保存，不随 WebApp 项目保存或打包</div></div>
        <div class="set-control set-control-full"><md-outlined-select class="md3-select set-select" id="setEditorFont">${editorFontOptionsHtml(s.fontFamily)}</md-outlined-select></div>
        <div class="set-font-preview" id="setFontPreview" aria-hidden="true"></div>
      </div>
      <div class="set-row set-row-stack">
        <div class="theme-actions">
          <button class="btn btn-tonal btn-sm" id="setFontImport">${icon('upload')}导入字体文件</button>
          <span class="theme-import-note">支持 TTF / OTF / WOFF / WOFF2，仅用于本机编辑器</span>
        </div>
        <input type="file" id="fontFileInput" accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2" hidden>
        <div class="theme-list" id="setFontCustomList">${customFontListHtml()}</div>
      </div>
      <div class="set-row">
        <div class="set-text"><div class="set-label">字体大小</div><div class="set-desc"><span id="setFontVal">${s.fontSize}</span> px · 本地 Monaco</div></div>
        <div class="set-control" style="width:150px"><input type="range" min="12" max="20" step="1" value="${s.fontSize}" id="setFontSize" style="width:100%;accent-color:var(--md-sys-color-primary)"></div>
      </div>
      <div class="set-row"><div class="set-text"><div class="set-label">自动换行</div><div class="set-desc">长代码行在编辑器内折行显示（默认关闭）</div></div><div class="set-control"><md-switch id="setWordWrap" ${s.wordWrap ? 'selected' : ''}></md-switch></div></div>
      <div class="set-row"><div class="set-text"><div class="set-label">Tab 宽度</div><div class="set-desc">缩进使用的空格数</div></div><div class="set-control"><div class="mini-seg" id="setTabSize"><button class="mini-opt ${s.tabSize === 2 ? 'active' : ''}" data-v="2">2 空格</button><button class="mini-opt ${s.tabSize === 4 ? 'active' : ''}" data-v="4">4 空格</button></div></div></div>
      <div class="set-row">
        <div class="set-text"><div class="set-label">代码缩略图 Minimap</div><div class="set-desc">在编辑区右侧显示整份代码的缩略图（默认关闭）</div></div>
        <div class="set-control"><div class="mini-seg" id="setMinimap">
          <button class="mini-opt ${s.minimap === 'on' ? 'active' : ''}" data-v="on">显示</button>
          <button class="mini-opt ${s.minimap === 'off' ? 'active' : ''}" data-v="off">隐藏</button>
        </div></div>
      </div>
      <div class="set-row"><div class="set-text"><div class="set-label">自动保存</div><div class="set-desc">按设定的时间间隔自动写入本机数据库</div></div><div class="set-control"><md-switch id="setAutoSave" ${s.autoSave ? 'selected' : ''}></md-switch></div></div>
      <div class="set-row set-row-stack">
        <div class="set-text"><div class="set-label">自动保存间隔</div><div class="set-desc">自动保存的触发间隔，默认 1 分钟</div></div>
        <div class="set-control set-control-full"><div class="mini-seg" id="setAutoSaveInterval">
          <button class="mini-opt ${Number(s.autoSaveInterval) === 30 ? 'active' : ''}" data-v="30">30 秒</button>
          <button class="mini-opt ${Number(s.autoSaveInterval) === 60 ? 'active' : ''}" data-v="60">1 分钟</button>
          <button class="mini-opt ${Number(s.autoSaveInterval) === 180 ? 'active' : ''}" data-v="180">3 分钟</button>
          <button class="mini-opt ${Number(s.autoSaveInterval) === 300 ? 'active' : ''}" data-v="300">5 分钟</button>
        </div></div>
      </div>
    </section>

    <section class="set-card set-group settings-detail-section" id="setPreview">
      <div class="set-group-title">预览</div>
      <div class="set-row"><div class="set-text"><div class="set-label">自动刷新预览</div><div class="set-desc">保存后自动重建预览窗口</div></div><div class="set-control"><md-switch id="setAutoRefresh" ${s.autoRefresh ? 'selected' : ''}></md-switch></div></div>
    </section>

    <section class="set-card set-group settings-detail-section" id="setAI">
      <div class="set-group-title">Neo Assistant</div>
      <div id="setAiSection"></div>
    </section>

    <section class="set-card set-group settings-detail-section" id="setData">
      <div class="set-group-title">数据</div>
      <div class="set-row"><div class="set-text"><div class="set-label">导出全部数据</div><div class="set-desc">项目、插件与设置打包为一个 JSON 备份</div></div><div class="set-control"><button class="btn btn-outlined btn-sm" id="setExportAll">${icon('download')}导出</button></div></div>
      <div class="set-row"><div class="set-text"><div class="set-label" style="color:var(--md-sys-color-error)">清空全部数据</div><div class="set-desc">删除所有项目、插件与设置，恢复初始状态</div></div><div class="set-control"><button class="btn btn-text btn-sm" id="setWipe" style="color:var(--md-sys-color-error)">${icon('delete')}清空</button></div></div>
    </section>

    <section class="set-card set-group settings-detail-section" id="setCredits">
      <div class="set-group-title">致谢</div>
      <button type="button" class="set-link-btn" id="setCreditsOpen">
        <span class="set-text">
          <span class="set-label">感谢项目及相关资源</span>
          <span class="set-desc">查看 WebNeo 使用的全部开源项目、图标与设计资源</span>
        </span>
        <span class="set-control">${icon('chevron_right')}</span>
      </button>
    </section>

    <section class="set-card set-group settings-detail-section" id="setAbout">
      <div class="set-group-title">关于</div>
      <div class="about-card">
        <div class="about-logo"><img src="icons/icon-192.png" alt="WebNeo" draggable="false"></div>
        <div class="about-name">WebNeo</div>
        <div class="about-ver">版本 V1.0 Beta 4 · 移动端网页开发 WebApp</div>
        <button class="btn btn-tonal btn-sm" id="setAboutOpen" style="margin-top:12px">${icon('info')}打开关于页</button>
      </div>
    </section>
    </div>`;

  openOverlayPage(page);
  if (section !== 'ai' && section !== 'about') { const scroller = $('settingsScroll'); if (scroller) scroller.scrollTop = 0; }

  const body = inner;
  const persist = () => { syncAiLegacyFields(); saveSettings(state.settings); pluginHost?.pushState(); };

  body.querySelector('#setAboutOpen')?.addEventListener('click', () => {
    const returnTarget = settingsOriginTarget();
    closeSettingsPage();
    setTimeout(() => openAboutPage(returnTarget), 160);
  });
  body.querySelector('#setCreditsOpen')?.addEventListener('click', () => openCreditsPage(settingsOriginTarget()));

  // Theme mode
  body.querySelectorAll('#setThemeMode .mini-opt').forEach((b) => b.addEventListener('click', () => {
    body.querySelectorAll('#setThemeMode .mini-opt').forEach((x) => x.classList.toggle('active', x === b));
    state.settings.themeMode = b.dataset.v;
    persist(); applyThemeNow();
    if (state.view === 'code') $('codeBody').style.background = '';
  }));
  // Seed swatches
  body.querySelectorAll('.swatch[data-seed]').forEach((b) => b.addEventListener('click', () => {
    state.settings.seedColor = b.dataset.seed;
    persist(); applyThemeNow();
    body.querySelectorAll('.swatch[data-seed]').forEach((x) => x.classList.toggle('active', x === b));
  }));
  body.querySelector('#setSeedCustom').addEventListener('input', (e) => {
    state.settings.seedColor = e.target.value;
    persist(); applyThemeNow();
    body.querySelectorAll('.swatch[data-seed]').forEach((x) => x.classList.remove('active'));
  });

  // Editor: highlight theme
  let themeSelect = body.querySelector('#setHighlightTheme');
  const themeList = body.querySelector('#setThemeCustomList');
  const onThemeSelectChange = () => {
    state.settings.editorTheme = themeSelect.value || 'auto';
    persist();
    applyEditorHighlightTheme();
    refreshHighlightPreview();
  };
  const bindThemeSelect = (el) => el?.addEventListener('change', onThemeSelectChange);
  bindThemeSelect(themeSelect);
  const refreshThemeUI = () => {
    // md-outlined-select 的选项需要在创建时带上 selected；直接改 innerHTML 后它会显示为空。
    const curTheme = state.settings.editorTheme || 'auto';
    themeSelect.outerHTML = `<md-outlined-select class="md3-select set-select" id="setHighlightTheme" value="${esc(curTheme)}">${editorThemeOptionsHtml(curTheme)}</md-outlined-select>`;
    themeSelect = body.querySelector('#setHighlightTheme');
    bindThemeSelect(themeSelect);
    themeList.innerHTML = customThemeListHtml();
    refreshHighlightPreview();
  };
  body.querySelector('#setThemeImport').addEventListener('click', () => body.querySelector('#themeFileInput').click());
  body.querySelector('#themeFileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      let raw;
      try { raw = JSON.parse(text); } catch { throw new Error('不是有效的 JSON 文件'); }
      const theme = normalizeImportedTheme(raw, file.name);
      state.settings.editorThemes.push(theme);
      state.settings.editorTheme = theme.id;
      persist();
      applyEditorHighlightTheme();
      refreshThemeUI();
      toast(`已导入并应用主题「${theme.name}」`, { type: 'success' });
    } catch (err) {
      toast('导入主题失败：' + (err.message || err), { type: 'error', duration: 3600 });
    }
  });
  themeList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-del-theme]');
    if (!btn) return;
    const id = btn.dataset.delTheme;
    const theme = state.settings.editorThemes.find((t) => t.id === id);
    if (!theme) return;
    state.settings.editorThemes = state.settings.editorThemes.filter((t) => t.id !== id);
    if (state.settings.editorTheme === id) state.settings.editorTheme = 'auto';
    persist();
    applyEditorHighlightTheme();
    refreshThemeUI();
    toast(`已删除自定义主题「${theme.name}」`, { duration: 1600 });
  });

  // Editor: font family / font size / wrap / tabs / minimap / autosave
  const fontSelect = body.querySelector('#setEditorFont');
  const fontPreview = body.querySelector('#setFontPreview');
  const refreshFontPreview = () => {
    const f = EDITOR_FONTS.find((x) => x.id === resolveEditorFontId(state.settings.fontFamily)) || EDITOR_FONTS[0];
    if (!fontPreview) return;
    fontPreview.style.fontFamily = f.stack;
    fontPreview.textContent = `const webneo = "${f.name}"; // 0123456789`;
  };
  const fontList = body.querySelector('#setFontCustomList');
  const fontFileInput = body.querySelector('#fontFileInput');
  const refreshFontUI = () => {
    if (fontSelect) {
      fontSelect.innerHTML = editorFontOptionsHtml(state.settings.fontFamily);
      fontSelect.value = state.settings.fontFamily;
    }
    if (fontList) fontList.innerHTML = customFontListHtml();
    refreshFontPreview();
  };
  refreshFontPreview();
  fontSelect?.addEventListener('change', () => {
    const id = resolveEditorFontId(fontSelect.value);
    state.settings.fontFamily = id;
    persist();
    refreshFontUI();
    editor?.setOptions({ fontFamily: id });
  });
  body.querySelector('#setFontImport')?.addEventListener('click', () => fontFileInput?.click());
  fontFileInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      if (!CUSTOM_FONT_EXTENSIONS.includes((file.name.split('.').pop() || '').toLowerCase())) {
        throw new Error('仅支持 TTF / OTF / WOFF / WOFF2 字体文件');
      }
      toast('正在导入字体…', { duration: 1200 });
      const { meta } = await importCustomEditorFont(file);
      if (!Array.isArray(state.settings.editorFonts)) state.settings.editorFonts = [];
      state.settings.editorFonts.push(meta);
      state.settings.fontFamily = meta.id;
      registerCustomEditorFonts(state.settings.editorFonts);
      persist();
      await editor?.setOptions({ fontFamily: meta.id });
      refreshFontUI();
      toast(`已导入并应用字体「${meta.name}」`, { type: 'success' });
    } catch (err) {
      toast('导入字体失败：' + (err && err.message ? err.message : err), { type: 'error', duration: 3600 });
    }
  });
  fontList?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-font]');
    if (!btn) return;
    const id = btn.dataset.delFont;
    const font = (state.settings.editorFonts || []).find((f) => f.id === id);
    if (!font) return;
    state.settings.editorFonts = state.settings.editorFonts.filter((f) => f.id !== id);
    await removeCustomEditorFont(id);
    if (state.settings.fontFamily === id) {
      state.settings.fontFamily = 'jetbrains-mono';
      editor?.setOptions({ fontFamily: state.settings.fontFamily });
    }
    persist();
    refreshFontUI();
    toast(`已删除自定义字体「${font.name}」`, { duration: 1600 });
  });
  body.querySelector('#setFontSize').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    state.settings.fontSize = v;
    body.querySelector('#setFontVal').textContent = String(v);
    persist(); editor?.setOptions({ fontSize: v });
  });
  body.querySelector('#setWordWrap').addEventListener('change', (e) => {
    state.settings.wordWrap = e.target.selected;
    persist(); editor?.setOptions({ wordWrap: state.settings.wordWrap });
  });
  body.querySelectorAll('#setTabSize .mini-opt').forEach((b) => b.addEventListener('click', () => {
    body.querySelectorAll('#setTabSize .mini-opt').forEach((x) => x.classList.toggle('active', x === b));
    state.settings.tabSize = Number(b.dataset.v);
    persist(); editor?.setOptions({ tabSize: state.settings.tabSize });
  }));
  body.querySelectorAll('#setMinimap .mini-opt').forEach((b) => b.addEventListener('click', () => {
    body.querySelectorAll('#setMinimap .mini-opt').forEach((x) => x.classList.toggle('active', x === b));
    state.settings.minimap = b.dataset.v;
    persist(); editor?.setOptions({ minimap: state.settings.minimap });
  }));
  body.querySelector('#setAutoSave').addEventListener('change', (e) => {
    state.settings.autoSave = e.target.selected;
    persist();
    if (state.settings.autoSave) {
      if (state.dirty) persistProject();
    } else {
      persistProject.cancel?.();
    }
    updateSavedStatus();
  });
  body.querySelectorAll('#setAutoSaveInterval .mini-opt').forEach((b) => b.addEventListener('click', () => {
    body.querySelectorAll('#setAutoSaveInterval .mini-opt').forEach((x) => x.classList.toggle('active', x === b));
    state.settings.autoSaveInterval = Number(b.dataset.v);
    persist();
    persistProject.cancel?.();
    if (state.settings.autoSave && state.dirty) persistProject();
  }));

  // Preview
  body.querySelector('#setAutoRefresh').addEventListener('change', (e) => {
    state.settings.autoRefresh = e.target.selected;
    persist();
  });

  // Neo Assistant: multi-API profiles + Toolcall toggles
  renderAiSettingsPanel(body, persist);

  // Data
  body.querySelector('#setExportAll').addEventListener('click', async () => {
    const data = await exportAllData();
    download(`webneo-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2), 'application/json');
    toast('已导出全部数据', { type: 'success' });
  });
  body.querySelector('#setWipe').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: '清空全部数据？', message: '所有项目、插件与设置都会被删除，且无法恢复。建议先导出备份。', confirmText: '清空并重启', danger: true });
    if (!ok) return;
    try { await clearNativeKeyBackups(); } catch { /* */ }
    try { indexedDB.deleteDatabase('webneo-db'); } catch { /* */ }
    try { localStorage.clear(); } catch { /* */ }
    location.reload();
  });

  // Settings hub: MD3 category list + search
  body.querySelectorAll('[data-settings-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.settingsTarget;
      if (target === 'about') { closeSettingsPage(); openAboutPage('hub'); return; }
      if (target === 'credits') { closeSettingsPage(); openCreditsPage('hub'); return; }
      openSettingsCategory(target);
    });
  });
  const searchInput = body.querySelector('#settingsSearchInput');
  const clearBtn = body.querySelector('#settingsSearchClear');
  const emptyEl = body.querySelector('#settingsSearchEmpty');
  const hubItems = [...body.querySelectorAll('.settings-hub-item')];
  const hubGroups = [...body.querySelectorAll('.settings-hub-group')];
  const applySearch = () => {
    const raw = String(searchInput?.value || '');
    const q = raw.trim().toLowerCase();
    let visible = 0;
    for (const it of hubItems) {
      const hit = !q || (it.dataset.search || '').includes(q);
      it.hidden = !hit;
      if (hit) visible++;
    }
    for (const g of hubGroups) {
      g.hidden = ![...g.querySelectorAll('.settings-hub-item')].some((it) => !it.hidden);
    }
    if (emptyEl) emptyEl.hidden = visible > 0;
    if (clearBtn) clearBtn.hidden = !raw;
  };
  searchInput?.addEventListener('input', applySearch);
  clearBtn?.addEventListener('click', () => {
    if (!searchInput) return;
    searchInput.value = '';
    applySearch();
    searchInput.focus();
  });

  if (section && findSettingsCategory(section)) openSettingsCategory(section);
  else showSettingsHub();
}

function closeSettingsPage() {
  flushAiDraftNow();
  const page = $('settingsPage');
  if (!page || !page.classList.contains('open')) return;
  closeOverlayPage(page);
}

/* ==========================================================================
   Misc sheets: about / menu / template etc.
   ========================================================================== */

function openMainMenu() {
  const p = state.project;
  const items = [];
  if (p && showCompileApkMenu(p)) {
    items.push({ icon: 'android', label: '编译为 APK', desc: projectHasPhp(p) ? '内嵌 PHP 运行时，输出到工程 build/' : '输出到工程 build/ 目录，可直接安装', onClick: () => openPackageSheet() });
  }
  items.push({ icon: 'add', label: '新建项目', onClick: () => openCreatePage() });
  items.push({ icon: 'folder_special', label: '导入 ZIP 项目', onClick: () => $('importZipFile')?.click() });
  items.push({ icon: 'upload', label: '导入 HTML / 项目 JSON', onClick: () => $('importFile').click() });
  if (p) {
    items.push({ icon: 'edit', label: '重命名当前项目', onClick: async () => {
      const name = await promptDialog({ title: '重命名项目', value: p.name, confirmText: '保存', validate: (v) => (!v ? '请输入项目名称' : v.length > 40 ? '名称最多 40 个字符' : '') });
      if (!name) return;
      p.name = name; p.updatedAt = Date.now();
      await saveProject(p);
      updateTopProject(); renderProjects();
      toast('已重命名', { type: 'success' });
    } });
    items.push({ icon: 'download', label: '导出项目 JSON', onClick: () => { download(`${safeFileName(p.name)}.webneo.json`, exportProjectJson(p), 'application/json'); toast('已导出项目 JSON', { type: 'success' }); } });
    items.push({ icon: 'ios_share', label: '导出单文件 HTML', desc: '内联全部本地样式与脚本', onClick: () => exportSingleHtml() });
  }
  items.push({ icon: 'search', label: '命令面板', onClick: () => openCommandPalette() });
  items.push({ icon: 'settings', label: '设置', onClick: () => openSettingsPage() });
  actionSheet('菜单', items);
}

/* ==========================================================================
   Plugins view
   ========================================================================== */

function renderPlugins() {
  renderPluginsUI(pluginHost, {
    installedPlugins: $('installedPlugins'), galleryPlugins: $('galleryPlugins'),
    pluginCount: $('pluginCount'), galleryCount: $('galleryCount'),
  }, renderPlugins);
}

/* ==========================================================================
   Mobile IDE UI (v1.2): icon toolbar, file-tree drawer, quick keys
   ========================================================================== */

function renderMobileBar() {
  const bar = $('mBar');
  if (!bar) return;
  bar.querySelectorAll('.mbar-group').forEach((g) => { g.hidden = g.dataset.for !== state.view; });
}

function drawerOpen() {
  return !!$('mDrawerLayer')?.classList.contains('open');
}

function openMobileDrawer() {
  if (!state.project) { toast('请先新建或打开一个项目'); return; }
  renderMobileTree();
  const layer = $('mDrawerLayer');
  if (!layer) return;
  layer.classList.add('open');
  layer.setAttribute('aria-hidden', 'false');
}

function closeMobileDrawer() {
  const layer = $('mDrawerLayer');
  if (!layer || !layer.classList.contains('open')) return;
  layer.classList.remove('open');
  layer.setAttribute('aria-hidden', 'true');
}

function buildFileTree(files, extraDirs = []) {
  const root = { dirs: new Map(), files: [] };
  for (const dirPath of extraDirs) {
    const parts = String(dirPath || '').split('/').filter(Boolean);
    let node = root;
    let prefix = '';
    for (const part of parts) {
      prefix = prefix ? `${prefix}/${part}` : part;
      if (!node.dirs.has(part)) node.dirs.set(part, { path: prefix, dirs: new Map(), files: [] });
      node = node.dirs.get(part);
    }
  }
  for (const path of Object.keys(files || {})) {
    const parts = String(path).split('/').filter(Boolean);
    if (!parts.length) continue;
    let node = root;
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { path: prefix, dirs: new Map(), files: [] });
      node = node.dirs.get(parts[i]);
    }
    node.files.push({ path, name: parts[parts.length - 1] });
  }
  return root;
}

function treeHtml(node) {
  let html = '';
  const dirs = [...node.dirs.values()].sort((a, b) => a.path.localeCompare(b.path, 'zh'));
  for (const dir of dirs) {
    const open = !state.collapsedDirs.has(dir.path);
    const name = dir.path.split('/').pop();
    html += `<button type="button" class="mt-row mt-dir" data-dir="${esc(dir.path)}" aria-expanded="${open}" title="长按管理文件夹">
      ${icon(open ? 'expand_more' : 'chevron_right', 'mt-chev')}
      ${icon(open ? 'folder_open' : 'folder', 'mt-folder')}
      <span class="mt-name">${esc(name)}</span>
    </button>`;
    if (open) html += `<div class="mt-children">${treeHtml(dir)}</div>`;
  }
  const files = [...node.files].sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  const bins = binariesOf(state.project);
  for (const f of files) {
    const isBin = bins[f.path] !== undefined;
    const kind = isBin ? binaryKind(f.path) : fileKind(f.path);
    const active = f.path === state.activeFile;
    const isImg = isBin && binaryKind(f.path) === 'image';
    const icHtml = isImg
      ? `<span class="mt-ic-wrap" data-thumb-wrap="${esc(f.path)}">${icon('image', 'mt-ficon mt-thumb-fallback')}<img class="mt-thumb" alt="" draggable="false" data-thumb-path="${esc(f.path)}"></span>`
      : icon(isBin ? binaryIconName(f.path) : (kind === 'html' ? 'code' : fileIconName(f.path)), 'mt-ficon k-' + kind);
    html += `<button type="button" class="mt-row mt-file ${active ? 'active' : ''} ${isBin ? 'mt-bin' : ''}" data-tree-file="${esc(f.path)}"${isBin ? ' data-tree-bin="1"' : ''} title="${isBin ? (isImg ? '点击查看图片，长按管理' : '点击查看操作，长按删除') : '长按重命名或删除'}">
      ${icHtml}
      <span class="mt-name">${esc(f.name)}</span>
      ${active && state.dirty ? '<i class="mt-dirty" aria-label="未保存"></i>' : ''}
    </button>`;
  }
  return html;
}

function renderMobileTree() {
  const host = $('mTree');
  if (!host) return;
  if (!state.project) { revokeTreeThumbs(); host.innerHTML = ''; return; }
  const root = buildFileTree(treeFilesOf(state.project), dirsOf(state.project));
  host.innerHTML = `
    <button type="button" class="mt-row mt-root" data-root="1" aria-expanded="${!state.rootCollapsed}">
      ${icon(state.rootCollapsed ? 'chevron_right' : 'expand_more', 'mt-chev')}
      ${icon(state.rootCollapsed ? 'folder' : 'folder_open', 'mt-folder mt-folder-root')}
      <span class="mt-name">${esc(state.project.name)}</span>
    </button>
    ${state.rootCollapsed ? '' : `<div class="mt-children mt-root-children">${treeHtml(root)}</div>`}`;
  hydrateTreeThumbs(host);
}

/** Delegated tree click handling (bound once in bindEvents). */
function onTreeClick(e) {
  const rootBtn = e.target.closest('[data-root]');
  if (rootBtn) {
    state.rootCollapsed = !state.rootCollapsed;
    renderMobileTree();
    return;
  }
  const dirBtn = e.target.closest('[data-dir]');
  if (dirBtn) {
    const path = dirBtn.dataset.dir;
    if (state.collapsedDirs.has(path)) state.collapsedDirs.delete(path);
    else state.collapsedDirs.add(path);
    renderMobileTree();
    return;
  }
  const fileBtn = e.target.closest('[data-tree-file]');
  if (fileBtn) {
    if (suppressTreeClick) { suppressTreeClick = false; return; }
    const path = fileBtn.dataset.treeFile;
    if (fileBtn.dataset.treeBin) {
      if (!isDesktopShell()) closeMobileDrawer();
      if (isImageBinaryPath(path)) openImagePreview(path);
      else openBinarySheet(path);
      return;
    }
    setActiveFile(path);
    if (!isDesktopShell()) closeMobileDrawer();
    if (state.view !== 'code') navigate('code');
  }
}

let treePressTimer = null;
let treePressStart = null;
let suppressTreeClick = false;
/** 长按菜单防重入：Android WebView 长按会同时触发 pointer 定时器与 contextmenu，两个菜单会叠在一起 */
let treeMenuAt = 0;

function openTreeMenuOnce(fn) {
  const now = Date.now();
  if (now - treeMenuAt < 900) return false;
  treeMenuAt = now;
  closeSheets();
  fn();
  return true;
}

function renameFilePrompt(path) {
  if (!state.project || state.project.files[path] === undefined) return;
  promptDialog({
    title: '重命名文件',
    label: '新文件路径',
    value: path,
    placeholder: '例如：pages/home.html',
    hint: '可同时修改文件名或移动到其他目录；已打开的标签会自动同步。',
    confirmText: '重命名',
    validate: (v) => {
      const np = String(v || '').trim().replace(/^\/+/, '').replace(/^\.\//, '');
      if (!np) return '请输入文件名';
      if (np === path) return '';
      if (state.project.files[np] !== undefined) return '同名文件已存在';
      return validateNewPath(np, state.project.files);
    },
  }).then((res) => {
    if (!res) return;
    const np = String(res).trim().replace(/^\/+/, '').replace(/^\.\//, '');
    if (np && np !== path) renameFile(path, np);
  });
}

async function deleteFileWithConfirm(path) {
  if (!state.project) return;
  if (isBinaryPath(path)) {
    const ok = await confirmDialog({ title: `删除 ${path}？`, message: '该文件将从工程中移除，无法恢复。', confirmText: '删除', danger: true });
    if (ok) { removeBinary(path); toast('已删除 ' + path); }
    return;
  }
  if (state.project.files[path] === undefined) return;
  const ok = await confirmDialog({
    title: `删除 ${path}？`,
    message: '文件将从项目中移除，此操作无法撤销。',
    confirmText: '删除',
    danger: true,
  });
  if (ok) deleteFile(path);
}

function openFileActionSheet(path) {
  if (!state.project) return;
  if (isBinaryPath(path)) { openBinarySheet(path); return; }
  if (state.project.files[path] === undefined) return;
  const items = [];
  if (/\.(html?|php)$/i.test(path)) {
    const isEntry = previewEntryFor(state.project) === path;
    items.push({
      icon: isEntry ? 'check_circle' : 'star',
      label: isEntry ? '当前预览入口' : '设为预览入口',
      desc: /\.php$/i.test(path) ? '预览时用内置 PHP 8.4 运行时执行这个脚本' : '运行预览与多端适配优先打开这个页面',
      onClick: async () => {
        if (isEntry) { toast('已经是预览入口', { duration: 1200 }); return; }
        state.project.entry = path;
        await saveProject(state.project);
        toast(`预览入口已设为 ${path}`, { type: 'success' });
        if (state.view === 'preview') refreshPreview({ silent: true });
        if (isSplitActive()) refreshSplitPreview();
      },
    });
  }
  items.push(
    { icon: 'edit', label: '重命名', desc: '修改文件名或移动到其他目录', onClick: () => renameFilePrompt(path) },
    { icon: 'delete', label: '删除文件', desc: '从项目中移除该文件', danger: true, onClick: () => deleteFileWithConfirm(path) },
    { icon: 'content_copy', label: '复制文件路径', onClick: () => copyText(path).then(() => toast('已复制路径', { duration: 1200 })).catch(() => {}) },
  );
  actionSheet(path, items);
}

/* ------------------------------ 文件夹操作 ------------------------------ */

function folderChildPaths(prefix) {
  const p = String(prefix || '').replace(/\/+$/, '');
  return Object.keys(treeFilesOf(state.project)).filter((f) => f === p ? false : f.startsWith(p + '/'));
}

/** 新建文件 / 新建文件夹 / 引入文件 的统一入口（dirPrefix 为空表示项目根目录） */
async function newFileIn(dirPrefix = '') {
  const res = await promptNewFileName(dirPrefix);
  if (!res) return;
  const path = String(res).trim().replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  if (!createFile(path, defaultContentForExt(path))) return;
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  if (dir) addDirs([dir]);
  expandDirPath(dir || dirPrefix);
  markDirty();
  saveProject(state.project);
  renderMobileTree();
}

async function newFolderIn(dirPrefix = '') {
  const res = await promptNewFolder(dirPrefix);
  if (!res) return;
  const path = String(res).trim().replace(/^\/+/, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/');
  if (!path) return;
  addDirs([path]);
  expandDirPath(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
  markDirty();
  await saveProject(state.project);
  renderMobileTree();
  toast(`已创建文件夹 ${path}/`, { type: 'success' });
}

const TEXT_FILE_RE = /\.(html?|css|js|mjs|cjs|jsx|tsx?|json|md|markdown|txt|text|svg|xml|webmanifest|ya?ml|toml|ini|conf|csv|log|map|vue|svelte|astro|py|sh|bat|env)$/i;

/** 从设备选择文件，放进目标文件夹（文本存进 files，图片 / 压缩包等存进 binaries） */
function importFilesInto(dirPrefix = '') {
  if (!state.project) return;
  const base = String(dirPrefix || '').replace(/\/+$/, '');
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
  document.body.appendChild(input);
  input.addEventListener('change', async () => {
    const list = [...(input.files || [])];
    input.remove();
    if (!list.length || !state.project) return;
    let added = 0;
    let skipped = 0;
    for (const file of list) {
      const name = String(file.name || '').replace(/^\/+/, '');
      if (!name || name.includes('..')) { skipped += 1; continue; }
      let path = base ? `${base}/${name}` : name;
      const existing = treeFilesOf(state.project);
      if (existing[path] !== undefined) {
        const slash = path.lastIndexOf('/');
        const dot = path.lastIndexOf('.');
        const hasExt = dot > slash;
        const stem = hasExt ? path.slice(0, dot) : path;
        const ext = hasExt ? path.slice(dot) : '';
        let i = 2;
        while (existing[`${stem}-${i}${ext}`] !== undefined) i += 1;
        path = `${stem}-${i}${ext}`;
      }
      try {
        const isText = TEXT_FILE_RE.test(name) || String(file.type || '').startsWith('text/');
        if (isText) {
          state.project.files[path] = await file.text();
          markDirty();
          added += 1;
        } else {
          await putBinary(path, file);
          added += 1;
        }
      } catch {
        skipped += 1;
      }
    }
    if (base) addDirs([base]);
    expandDirPath(base);
    await saveProject(state.project);
    renderMobileTree();
    toast(skipped ? `已引入 ${added} 个文件，${skipped} 个跳过` : `已引入 ${added} 个文件`, { type: 'success' });
  });
  input.click();
}

/** 重命名 / 移动整个文件夹：文字文件走 renameFile（同步 Monaco 模型与标签），二进制直接搬 key */
function renameFolder(oldPrefix, newPrefix) {
  if (!state.project) return false;
  const oldP = String(oldPrefix || '').replace(/\/+$/, '');
  const newP = String(newPrefix || '').trim().replace(/^\/+/, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/');
  if (!newP || newP === oldP) return true;
  if (newP.startsWith(oldP + '/')) { toast('不能把文件夹移动到自己的子目录里', { type: 'error' }); return false; }
  const files = state.project.files;
  const bins = binariesOf(state.project);
  const moves = [];
  for (const p of Object.keys(treeFilesOf(state.project))) {
    if (p.startsWith(oldP + '/')) moves.push([p, `${newP}/${p.slice(oldP.length + 1)}`]);
  }
  const moving = new Set(moves.map(([from]) => from));
  const taken = new Set(Object.keys(treeFilesOf(state.project)).filter((p) => !moving.has(p)));
  for (const [, to] of moves) {
    if (taken.has(to)) { toast(`目标位置已存在 ${to}`, { type: 'error' }); return false; }
  }
  for (const [from, to] of moves) {
    if (files[from] !== undefined) renameFile(from, to, { silent: true });
    else if (bins[from] !== undefined) {
      state.project.binaries = { ...binariesOf(state.project), [to]: bins[from] };
      delete state.project.binaries[from];
    }
  }
  const dirSet = new Set();
  for (const d of dirsOf(state.project)) {
    if (d === oldP || d.startsWith(oldP + '/')) dirSet.add(newP + d.slice(oldP.length));
    else dirSet.add(d);
  }
  dirSet.add(newP);
  state.project.dirs = [...dirSet].sort();
  pruneEmptyAncestors(oldP);
  const collapsed = new Set();
  for (const d of state.collapsedDirs) {
    if (d === oldP || d.startsWith(oldP + '/')) collapsed.add(newP + d.slice(oldP.length));
    else collapsed.add(d);
  }
  state.collapsedDirs = collapsed;
  markDirty();
  saveProject(state.project);
  renderMobileTree();
  toast(`已重命名为 ${newP}/`, { type: 'success' });
  return true;
}

function promptRenameFolder(prefix) {
  promptDialog({
    title: '重命名文件夹',
    label: '新的文件夹路径',
    value: prefix,
    placeholder: '例如：assets、pages/blog',
    hint: '文件夹里的文件会一起移动；已打开的标签、入口文件会自动同步。',
    confirmText: '重命名',
    validate: (v) => {
      const p = String(v || '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
      if (!p) return '请输入文件夹名';
      if (p === prefix) return '';
      if (p.includes('..') || p.includes('\\') || p.length > 120) return '路径不合法';
      if (!/^[\w\u4e00-\u9fa5][\w\u4e00-\u9fa5./ -]*$/.test(p)) return '文件夹名只能包含字母、数字、中文与 - _ . /';
      if (p.startsWith(prefix + '/')) return '不能移动到自己的子目录里';
      if (dirsOf(state.project).includes(p)) return '同名文件夹已存在';
      return '';
    },
  }).then((res) => {
    if (!res) return;
    const p = String(res).trim().replace(/^\/+/, '').replace(/\/+$/, '');
    if (p && p !== prefix) renameFolder(prefix, p);
  });
}

async function deleteFolderWithConfirm(prefix) {
  if (!state.project) return;
  const paths = folderChildPaths(prefix);
  const all = Object.keys(treeFilesOf(state.project));
  const htmls = all.filter((p) => /\.html?$/i.test(p));
  const remain = htmls.filter((p) => !paths.includes(p));
  if (htmls.length && !remain.length) { toast('这个文件夹里是项目最后一个 HTML 入口，不能删除', { type: 'error' }); return; }
  const ok = await confirmDialog({
    title: `删除文件夹 ${prefix}/？`,
    message: paths.length ? `其中的 ${paths.length} 个文件会一起删除，此操作无法撤销。` : '这是一个空文件夹。',
    confirmText: '删除',
    danger: true,
  });
  if (!ok) return;
  for (const p of paths) {
    if (isBinaryPath(p)) removeBinary(p);
    else deleteFile(p, { silent: true });
  }
  dropDirsUnder(prefix);
  pruneEmptyAncestors(prefix);
  markDirty();
  await saveProject(state.project);
  renderMobileTree();
  renderFileTabs();
  toast(`已删除 ${prefix}/`);
}

function openFolderActionSheet(prefix) {
  if (!state.project) return;
  const count = folderChildPaths(prefix).length;
  const name = prefix.split('/').filter(Boolean).pop() || prefix;
  actionSheet(`${name}/`, [
    { icon: 'note_add', label: '新建文件', desc: '在这个文件夹里新建文件', onClick: () => newFileIn(prefix) },
    { icon: 'create_new_folder', label: '新建子文件夹', onClick: () => newFolderIn(prefix) },
    { icon: 'upload', label: '引入文件', desc: '从设备选择文件放进这个文件夹', onClick: () => importFilesInto(prefix) },
    { icon: 'edit', label: '重命名文件夹', desc: '改名字或移动到其他目录', onClick: () => promptRenameFolder(prefix) },
    { icon: 'delete', label: '删除文件夹', desc: count ? `其中含 ${count} 个文件` : '空文件夹', danger: true, onClick: () => deleteFolderWithConfirm(prefix) },
    { icon: 'content_copy', label: '复制文件夹路径', onClick: () => copyText(`${prefix}/`).then(() => toast('已复制路径', { duration: 1200 })).catch(() => {}) },
  ]);
}

function bindTreeGestures() {
  const tree = $('mTree');
  if (!tree) return;
  tree.addEventListener('click', onTreeClick);
  tree.addEventListener('pointerdown', (e) => {
    const row = e.target.closest('[data-tree-file], [data-dir]');
    if (!row) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    suppressTreeClick = false;
    const path = row.dataset.treeFile;
    const dir = row.dataset.dir;
    treePressStart = { x: e.clientX, y: e.clientY };
    clearTimeout(treePressTimer);
    treePressTimer = setTimeout(() => {
      treePressTimer = null;
      suppressTreeClick = true;
      setTimeout(() => { suppressTreeClick = false; }, 700);
      armGhostClickGuard();
      try { navigator.vibrate?.(15); } catch { /* */ }
      openTreeMenuOnce(() => {
        if (dir) openFolderActionSheet(dir);
        else if (isBinaryPath(path)) openBinarySheet(path);
        else openFileActionSheet(path);
      });
    }, 500);
  });
  tree.addEventListener('pointermove', (e) => {
    if (!treePressStart) return;
    if (Math.hypot(e.clientX - treePressStart.x, e.clientY - treePressStart.y) > 10) {
      clearTimeout(treePressTimer);
      treePressTimer = null;
      treePressStart = null;
    }
  });
  const endPress = () => {
    if (treePressTimer) { clearTimeout(treePressTimer); treePressTimer = null; }
    treePressStart = null;
  };
  tree.addEventListener('pointerup', endPress);
  tree.addEventListener('pointercancel', endPress);
  tree.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const dirRow = e.target.closest('[data-dir]');
    const row = e.target.closest('[data-tree-file]');
    if (!dirRow && !row) return;
    openTreeMenuOnce(() => {
      if (dirRow) openFolderActionSheet(dirRow.dataset.dir);
      else if (row.dataset.treeBin) openBinarySheet(row.dataset.treeFile);
      else openFileActionSheet(row.dataset.treeFile);
    });
  });
}

function allDirPaths() {
  const out = [...dirsOf(state.project)];
  for (const path of Object.keys(treeFilesOf(state.project))) {
    const parts = String(path).split('/');
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) { prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]; out.push(prefix); }
  }
  return [...new Set(out)];
}

function locateActiveFileInTree() {
  if (!state.project || !state.activeFile) return;
  state.rootCollapsed = false;
  const parts = state.activeFile.split('/');
  let prefix = '';
  for (let i = 0; i < parts.length - 1; i++) { prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]; state.collapsedDirs.delete(prefix); }
  renderMobileTree();
  requestAnimationFrame(() => {
    const el = $('mTree')?.querySelector('.mt-file.active');
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
}

async function exitProject() {
  closeMobileDrawer();
  const p = state.project;
  try {
    if (p) await persistProject.flush?.();
  } catch { /* */ }
  state.project = null;
  state.activeFile = null;
  state.openTabs = [];
  state.dirtyFiles = new Set();
  state.collapsedDirs = new Set();
  state.rootCollapsed = false;
  state.settings.activeProjectId = null;
  saveSettings(state.settings);
  editor?.reset();
  updateTopProject();
  ai?.setScope(null);
  renderFileTabs();
  renderCodeToolbar();
  navigate('projects');
  toast('已退出项目', { duration: 1400 });
}

function openPreviewWithConsole(showConsole = false) {
  if (!state.project) { toast('请先新建或打开一个项目'); return; }
  navigate('preview');
  if (showConsole) requestAnimationFrame(() => togglePreviewConsole(true));
}

function openCodeMoreSheet() {
  const items = [];
  const canApk = showCompileApkMenu(state.project);
  // 仅 WebApp 项目在菜单首项提供编译；Web 项目不显示编译入口，AI 助手顶到第 1 项
  if (canApk) items.push({ icon: 'android', label: '编译为 APK', desc: projectHasPhp(state.project) ? '内嵌 PHP 运行时，输出到工程 build/' : '输出到工程 build/ 目录，可直接安装', onClick: () => openPackageSheet() });
  items.push({ icon: 'wand_stars', label: 'Neo Assistant', desc: '让 Neo Assistant 读写 WebNeo 里任意项目', onClick: () => ai.toggle() });
  items.push({ icon: 'format_align_left', label: '格式化文件', desc: '整理当前文件的缩进与换行', onClick: () => doFormat() });
  const prob = state.project ? lspProblems(state.project) : { errors: 0, warnings: 0 };
  items.push({ icon: 'bug_report', label: '问题', desc: `${prob.errors} 个错误 · ${prob.warnings} 个警告（HTML/CSS/JS 本地语言服务）`, onClick: () => openProblemsSheet() });
  items.push({ icon: 'search', label: '查找', onClick: () => { editor?.find(); } });
  items.push({ icon: 'design_services', label: '可视化编辑', desc: '点选预览元素改样式', onClick: () => navigate('visual') });
  for (const t of pluginHost.getToolbars()) {
    items.push({ icon: t.icon || 'extension', label: t.label || t.title, onClick: () => {
      try { t?.run(); } catch (e) { toast('插件命令出错：' + e.message, { type: 'error' }); }
    } });
  }
  items.push({ icon: 'extension', label: '插件管理', onClick: () => navigate('plugins') });
  items.push({ icon: 'settings', label: '设置', onClick: () => openSettingsPage() });
  actionSheet('更多操作', items);
}

function syncProjectSearchState() {
  const bar = $('mSearchBar');
  const inp = $('mSearchInput');
  if (bar && inp) bar.classList.toggle('has-query', !!inp.value.trim());
}

function toggleProjectSearch(force) {
  const bar = $('mSearchBar');
  if (!bar) return;
  const show = typeof force === 'boolean' ? force : bar.hidden;
  bar.hidden = !show;
  if (show) {
    syncProjectSearchState();
    setTimeout(() => $('mSearchInput')?.focus(), 30);
  } else {
    state.projectQuery = '';
    const inp = $('mSearchInput');
    if (inp) inp.value = '';
    bar.classList.remove('has-query');
    renderProjects();
  }
}

function sortDirLabel(mode, reverse) {
  if (mode === 'name') return reverse ? 'Z-A' : 'A-Z';
  return reverse ? '旧→新' : '新→旧';
}

function sortReverseDesc(mode, reverse) {
  if (mode === 'name') {
    return reverse
      ? '当前按名称 Z-A（含拼音首字母）排列，关闭后恢复 A-Z'
      : '当前按名称 A-Z（含拼音首字母）排列，开启后变为 Z-A';
  }
  return reverse
    ? '当前按更改时间从早到晚排列，关闭后恢复最近优先'
    : '当前按更改时间从新到旧排列，开启后变为从早到晚';
}

/** 项目排序菜单：名称 / 更改时间 + 可独立开关的「反转顺序」。 */
function openProjectSortSheet() {
  const mode = state.projectSort === 'name' ? 'name' : 'recent';
  const rev = !!state.projectSortReverse;
  const optHtml = (id, ic, label, desc) => {
    const on = mode === id;
    return `<button type="button" class="sort-item ${on ? 'on' : ''}" data-sort="${id}" role="radio" aria-checked="${on}">
      <span class="sort-ic">${icon(ic)}</span>
      <span class="sort-text">
        <span class="sort-label">${esc(label)}</span>
        <span class="sort-desc">${esc(desc)}</span>
      </span>
      <span class="sort-dir" data-dir="${id}">${sortDirLabel(id, rev)}</span>
      <span class="sort-check">${icon(on ? 'check_circle' : 'radio_button_unchecked')}</span>
    </button>`;
  };
  const content = `<div class="sort-menu" role="radiogroup" aria-label="项目排序方式">
    ${optHtml('name', 'text_fields', '名称', '按名称字母与拼音首字母排序')}
    ${optHtml('recent', 'history', '更改时间', '按项目最近更改时间排序')}
    <div class="sort-divider" aria-hidden="true"></div>
    <div class="sort-item sort-reverse" id="sortReverseRow" role="group" aria-label="反转顺序">
      <span class="sort-ic">${icon('swap_vert')}</span>
      <span class="sort-text">
        <span class="sort-label">反转顺序</span>
        <span class="sort-desc" id="sortRevDesc">${esc(sortReverseDesc(mode, rev))}</span>
      </span>
      <md-switch id="sortReverseSwitch" ${rev ? 'selected' : ''} aria-label="反转顺序"></md-switch>
    </div>
  </div>`;
  const sh = openSheet({ title: '项目排序', subtitle: '选择排序方式；可开启反转顺序', content, className: 'sheet-sort-menu' });
  const row = sh.body.querySelector('#sortReverseRow');
  const sw = sh.body.querySelector('#sortReverseSwitch');
  const syncReverseUI = () => {
    const curMode = state.projectSort === 'name' ? 'name' : 'recent';
    const curRev = !!state.projectSortReverse;
    if (sw) sw.selected = curRev;
    row?.setAttribute('aria-pressed', String(curRev));
    const desc = sh.body.querySelector('#sortRevDesc');
    if (desc) desc.textContent = sortReverseDesc(curMode, curRev);
    sh.body.querySelectorAll('[data-dir]').forEach((el) => {
      el.textContent = sortDirLabel(el.dataset.dir, curRev);
    });
  };
  const applyReverse = (next) => {
    state.projectSortReverse = !!next;
    renderProjects();
    syncReverseUI();
  };
  sw?.addEventListener('change', () => applyReverse(!!sw.selected));
  row?.addEventListener('click', (e) => {
    if (e.target.closest('md-switch')) return;
    applyReverse(!state.projectSortReverse);
  });
  sh.body.querySelectorAll('[data-sort]').forEach((btn) => btn.addEventListener('click', () => {
    state.projectSort = btn.dataset.sort === 'name' ? 'name' : 'recent';
    renderProjects();
    sh.close();
  }));
  syncReverseUI();
}

/* ==========================================================================
   Statics: icons, quick actions, events
   ========================================================================== */

function decorateStaticIcons() {
  $('btnMenu').innerHTML = icon('menu');
  $('btnPalette').innerHTML = icon('search');
  if ($('btnTerminal')) {
    $('btnTerminal').innerHTML = icon('terminal');
    $('btnTerminal').title = '终端';
  }
  $('btnPackage').innerHTML = icon('deployed_code');
  $('btnPackage').title = '打包项目（APK / PWA）';
  $('btnSettings').innerHTML = icon('settings');
  $('fabAI').innerHTML = icon('wand_stars');
  if ($('vsSearchIc')) $('vsSearchIc').innerHTML = icon('search');
  const vsViewIcons = { projects: 'folder_open', code: 'code', preview: 'play_arrow', visual: 'design_services', plugins: 'extension' };
  document.querySelectorAll('#vsActivity .vs-act[data-view]').forEach((btn) => {
    btn.innerHTML = icon(vsViewIcons[btn.dataset.view] || 'circle');
  });
  if ($('vsActAI')) $('vsActAI').innerHTML = icon('wand_stars');
  if ($('vsActTerminal')) $('vsActTerminal').innerHTML = icon('terminal');
  if ($('vsActSettings')) $('vsActSettings').innerHTML = icon('settings');
  $('btnNewProject').innerHTML = `${icon('add')}<span>新建项目</span>`;
  $('btnImportProject').innerHTML = `${icon('upload')}<span>导入</span>`;
  $('splitRefresh').innerHTML = icon('refresh');
  $('btnPreviewMenu').innerHTML = icon('more_vert');
  $('btnPreviewRefresh') && ($('btnPreviewRefresh').innerHTML = icon('refresh'));
  $('settingsBack') && ($('settingsBack').innerHTML = icon('arrow_back'));
  $('btnVisualMore') && ($('btnVisualMore').innerHTML = icon('more_vert'));
  $('btnClearConsole').innerHTML = icon('cleaning_services');
  $('btnCloseConsole').innerHTML = icon('expand_more');
  $('btnVisualUndo').innerHTML = icon('undo');
  $('btnVisualRedo').innerHTML = icon('redo');
  $('btnVisualReload').innerHTML = icon('refresh');
  $('btnVisualMore') && ($('btnVisualMore').innerHTML = icon('more_vert'));
  $('btnVisualClose') && ($('btnVisualClose').innerHTML = icon('close'));
  $('btnPluginDocs').innerHTML = `${icon('school')}<span>开发手册</span>`;
  $('btnPluginInstall').innerHTML = `${icon('upload')}<span>从 .js 文件安装插件</span>`;
  $('editorEmptyIcon').innerHTML = icon('description');
  $('imageViewerClose') && ($('imageViewerClose').innerHTML = icon('close'));
  // v1.2 mobile IDE toolbar + drawer icons
  const mobileIcons = {
    mMenu: 'menu', mSearch: 'search', mSort: 'sort', mTerminal: 'terminal', mSettings: 'settings', mCodeTerminal: 'terminal',
    hdPluginsIc: 'extension', hdDocsIc: 'school', hdImportZipIc: 'folder_special',
    cpClose: 'arrow_back', createCube: 'deployed_code',
    cpTypeWebIc: 'language', cpTypeAppIc: 'android', cpTypeCaret: 'expand_more',
    mDrawerBtn: 'menu', mUndo: 'undo', mRedo: 'redo', mRun: 'play_arrow.fill', mSave: 'save', mMore: 'more_vert',
    mBackPreview: 'arrow_back', mPrevRefresh: 'refresh', mPrevMenu: 'more_vert',
    mBackVisual: 'arrow_back', mVisUndo: 'undo', mVisRedo: 'redo', mVisMore: 'more_vert',
    mBackPlugins: 'arrow_back', mPluginDocs: 'school', pluginsBack: 'arrow_back',
    mdLocate: 'my_location', mdCollapse: 'unfold_less', mdExpand: 'unfold_more',
    mdAddFile: 'add', mdSave: 'save', mdExitIcon: 'logout', mFabNew: 'add',
    mSearchIcon: 'search', mSearchClear: 'close',
  };
  for (const [id, name] of Object.entries(mobileIcons)) {
    const el = $(id);
    if (el) el.innerHTML = icon(name);
  }
  // bottom nav icons (slots)
  const navIcons = {
    projects: ['folder_open', 'folder_open.fill'],
    code: ['code', 'code.fill'],
    preview: ['play_arrow', 'play_arrow.fill'],
    visual: ['design_services', 'design_services.fill'],
    plugins: ['extension', 'extension.fill'],
  };
  document.querySelectorAll('#bottomNav md-navigation-tab').forEach((tab) => {
    const pair = navIcons[tab.dataset.view];
    if (!pair) return;
    tab.innerHTML = `<span slot="inactive-icon" style="display:grid;place-items:center">${icon(pair[0])}</span><span slot="active-icon" style="display:grid;place-items:center">${icon(pair[1])}</span>`;
  });
}

function bindEvents() {
  // Top bar
  $('btnMenu').addEventListener('click', openMainMenu);
  $('btnPalette').addEventListener('click', openCommandPalette);
  $('vsCommandCenter')?.addEventListener('click', openCommandPalette);
  document.querySelectorAll('#vsActivity .vs-act[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.view));
  });
  $('vsActAI')?.addEventListener('click', () => ai.toggle());
  $('vsActTerminal')?.addEventListener('click', openTerminalSheet);
  $('vsActSettings')?.addEventListener('click', () => openSettingsPage());
  $('btnTerminal')?.addEventListener('click', openTerminalSheet);
  $('btnPackage').addEventListener('click', openPackageSheet);
  $('btnSettings').addEventListener('click', () => openSettingsPage());
  $('settingsBack')?.addEventListener('click', settingsHandleBack);
  $('fabAI').addEventListener('click', () => ai.toggle());

  // Mobile IDE toolbar (v1.2)
  $('mMenu')?.addEventListener('click', openHomeDrawer);
  $('mSearch')?.addEventListener('click', () => toggleProjectSearch());
  $('mSort')?.addEventListener('click', openProjectSortSheet);
  $('mTerminal')?.addEventListener('click', openTerminalSheet);
  $('mSettings')?.addEventListener('click', () => openSettingsPage());
  $('mDrawerBtn')?.addEventListener('click', openMobileDrawer);
  $('mUndo')?.addEventListener('click', () => editor?.undo());
  $('mRedo')?.addEventListener('click', () => editor?.redo());
  $('mRun')?.addEventListener('click', () => openPreviewWithConsole(false));
  $('mCodeTerminal')?.addEventListener('click', openTerminalSheet);
  $('mSave')?.addEventListener('click', () => saveNow(true));
  $('mMore')?.addEventListener('click', openCodeMoreSheet);
  $('lspChip')?.addEventListener('click', openProblemsSheet);
  $('svgFab')?.addEventListener('click', toggleSvgPreview);
  $('imageViewerClose')?.addEventListener('click', closeImagePreview);
  $('imageViewer')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget || e.target.classList.contains('image-viewer-stage')) closeImagePreview();
  });
  $('mBackPreview')?.addEventListener('click', () => navigate('code'));
  $('mBackVisual')?.addEventListener('click', () => navigate('code'));
  $('mBackPlugins')?.addEventListener('click', () => navigate('projects'));
  $('pluginsBack')?.addEventListener('click', () => navigate('projects'));
  $('mPrevMenu')?.addEventListener('click', openPreviewMenu);
  $('btnPreviewMenu')?.addEventListener('click', openPreviewMenu);
  $('btnVisualMore')?.addEventListener('click', openVisualMoreSheet);
  initVisualRuler();
  $('mVisUndo')?.addEventListener('click', () => visual?.undo());
  $('mVisRedo')?.addEventListener('click', () => visual?.redo());
  $('mVisMore')?.addEventListener('click', openVisualMoreSheet);
  $('mPluginDocs')?.addEventListener('click', openPluginDocs);
  $('mFabNew')?.addEventListener('click', openTemplateSheet);
  $('mSearchInput')?.addEventListener('input', (e) => { state.projectQuery = e.target.value; syncProjectSearchState(); renderProjects(); });
  $('mSearchClear')?.addEventListener('click', () => {
    const inp = $('mSearchInput');
    if (inp) { inp.value = ''; inp.focus(); }
    state.projectQuery = '';
    syncProjectSearchState();
    renderProjects();
  });
  // Drawer
  $('mDrawerScrim')?.addEventListener('click', closeMobileDrawer);

  // Home side drawer (v1.4)
  $('mHomeScrim')?.addEventListener('click', closeHomeDrawer);
  $('hdPlugins')?.addEventListener('click', () => { closeHomeDrawer(); navigate('plugins'); });
  $('hdDocs')?.addEventListener('click', () => { closeHomeDrawer(); openPluginDocs(); });
  $('hdImportZip')?.addEventListener('click', () => { closeHomeDrawer(); $('importZipFile')?.click(); });
  $('importZipFile')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    await importZipProject(file);
  });

  // Create project page (v1.4)
  $('cpClose')?.addEventListener('click', closeCreatePage);
  $('cpTypeBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('cpTypeMenu');
    if (menu.hidden) openCreateTypeMenu(); else menu.hidden = true;
  });
  $('cpTypeMenu')?.querySelectorAll('[data-type]').forEach((b) => b.addEventListener('click', () => {
    const prevType = createState.type;
    createState.type = b.dataset.type === 'webapp' ? 'webapp' : 'web';
    const nameInp = $('cpName');
    if (nameInp && prevType !== createState.type) {
      const prevDefault = CREATE_TYPES[prevType].defaultName;
      const nextDefault = CREATE_TYPES[createState.type].defaultName;
      if (nameInp.dataset.touched !== '1' || nameInp.value.trim() === prevDefault || !nameInp.value.trim()) {
        nameInp.value = nextDefault;
        nameInp.dataset.touched = '';
        const app = $('cpAppName');
        if (app && app.dataset.touched !== '1') app.value = nextDefault;
        if ($('cpPkg') && $('cpPkg').dataset.touched !== '1') $('cpPkg').value = slugifyPackage(nextDefault);
      }
    }
    if (createState.type === 'webapp' && !isValidPackageName($('cpPkg').value.trim())) {
      $('cpPkg').value = slugifyPackage($('cpName').value.trim() || $('cpAppName').value.trim());
    }
    $('cpTypeMenu').hidden = true;
    createTypeUI();
  }));
  document.addEventListener('click', (e) => {
    const menu = $('cpTypeMenu');
    if (!menu || menu.hidden) return;
    if (!menu.contains(e.target) && e.target !== $('cpTypeBtn') && !$('cpTypeBtn')?.contains(e.target)) menu.hidden = true;
  });
  $('cpTplBtn')?.addEventListener('click', openCreateTemplateChooser);
  $('cpCreate')?.addEventListener('click', submitCreatePage);
  $('cpName')?.addEventListener('input', () => {
    $('cpName').dataset.touched = '1';
    const name = $('cpName').value.trim();
    const app = $('cpAppName');
    if (app.dataset.touched !== '1') app.value = name;
    if ($('cpPkg').dataset.touched !== '1') $('cpPkg').value = slugifyPackage(name);
  });
  $('cpAppName')?.addEventListener('input', () => { $('cpAppName').dataset.touched = '1'; });
  $('cpPkg')?.addEventListener('input', () => { $('cpPkg').dataset.touched = '1'; });
  $('cpName')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitCreatePage(); } });
  $('cpIconBtn')?.addEventListener('click', () => $('cpIconFile')?.click());
  $('cpIconReset')?.addEventListener('click', resetCreateIcon);
  $('cpIconFile')?.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\//.test(file.type)) { toast('请选择图片文件', { type: 'error' }); return; }
    if (file.size > 8 * 1024 * 1024) { toast('图标文件过大（上限 8MB）', { type: 'error' }); return; }
    if (createState.iconUrl) {
      try { URL.revokeObjectURL(createState.iconUrl); } catch { /* ignore */ }
    }
    createState.iconFile = file;
    createState.iconUrl = URL.createObjectURL(file);
    createState.iconName = file.name;
    const prev = $('cpIconPrev');
    if (prev) prev.src = createState.iconUrl;
    const nameEl = $('cpIconName');
    if (nameEl) nameEl.textContent = file.name;
    const resetBtn = $('cpIconReset');
    if (resetBtn) resetBtn.hidden = false;
  });
  // VS Code-style tabs: empty-editor CTA + horizontal wheel scrolling
  $('editorEmptyBtn')?.addEventListener('click', () => {
    if (isCompactLayout()) openMobileDrawer();
    else openFilePicker();
  });
  $('fileTabs')?.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      $('fileTabs').scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });
  $('mdLocate')?.addEventListener('click', locateActiveFileInTree);
  $('mdCollapse')?.addEventListener('click', () => {
    state.collapsedDirs = new Set(allDirPaths());
    state.rootCollapsed = true;
    renderMobileTree();
  });
  $('mdExpand')?.addEventListener('click', () => {
    state.collapsedDirs.clear();
    state.rootCollapsed = false;
    renderMobileTree();
  });
  bindTreeGestures();
  $('mdAddFile')?.addEventListener('click', () => {
    actionSheet('在根目录添加……', [
      { icon: 'note_add', label: '新建文件', desc: '任意扩展名，未知类型按纯文本编辑', onClick: () => newFileIn('') },
      { icon: 'create_new_folder', label: '新建文件夹', desc: '可建多级目录，空文件夹也会留在文件树', onClick: () => newFolderIn('') },
      { icon: 'upload', label: '引入文件', desc: '从设备导入文件到项目根目录', onClick: () => importFilesInto('') },
    ]);
  });
  $('mdSave')?.addEventListener('click', () => { saveNow(true); renderMobileTree(); });
  $('mdExit')?.addEventListener('click', exitProject);
  // Quick-keys row above the soft keyboard
  document.querySelectorAll('#quickKeys button[data-k]').forEach((b) => b.addEventListener('click', (ev) => {
    ev.preventDefault();
    if (!editorReady || !editor) { toast('编辑器尚未就绪，请稍候'); return; }
    const k = b.dataset.k;
    editor.insertText(k === 'Tab' ? '  ' : k);
  }));
  initSymbolToolbar();

  // Bottom navigation
  $('bottomNav').addEventListener('navigation-bar-activated', (e) => {
    const idx = e.detail?.activeIndex ?? $('bottomNav').activeIndex;
    const tabs = [...$('bottomNav').querySelectorAll('md-navigation-tab')];
    const view = tabs[idx]?.dataset.view;
    if (view) navigate(view);
  });

  // Projects
  $('btnNewProject').addEventListener('click', openTemplateSheet);
  $('iconFile')?.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\//.test(file.type)) { toast('请选择图片文件', { type: 'error' }); return; }
    if (!state.project) { toast('请先打开一个项目', { type: 'error' }); return; }
    const ext = (file.name.split('.').pop() || 'png').toLowerCase();
    const path = `icons/icon.${ext}`;
    if (!dirsOf(state.project).includes('icons')) state.project.dirs = [...dirsOf(state.project), 'icons'].sort();
    await putBinary(path, file);
    state.project.iconPath = path;
    if (isWebAppProject(state.project)) state.project.files = writeWebappManifest(state.project.files, { iconPath: path });
    await saveProject(state.project);
    toast(`图标已保存到 ${path}`, { type: 'success' });
    closeSheets();
    setTimeout(() => openPackageSheet(), 220);
  });
  $('btnImportProject').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) { toast('文件过大（上限 4MB）', { type: 'error' }); return; }
    const text = await file.text();
    const draft = parseImportedFile(file.name, text);
    if (!draft) { toast('无法识别这个文件，请导入 .html 或 WebNeo 导出的 .json', { type: 'error' }); return; }
    const p = createProject({ name: draft.name, description: draft.description || '从文件导入', files: draft.files, entry: draft.entry, icon: 'folder_open' });
    await saveProject(p);
    state.projects.unshift(p);
    await openProject(p.id, { go: true });
    toast(`已导入「${p.name}」`, { type: 'success' });
  });

  // Preview view（刷新在标题栏，控制台 / 清除缓存 / 多端适配收进「预览菜单」）
  const doPreviewRefresh = () => { refreshPreview(); toast('预览已刷新', { duration: 1200 }); };
  $('splitRefresh').addEventListener('click', () => { refreshSplitPreview(); toast('分屏预览已刷新', { duration: 1200 }); });
  $('mPrevRefresh')?.addEventListener('click', doPreviewRefresh);
  $('btnPreviewRefresh')?.addEventListener('click', doPreviewRefresh);
  $('btnCloseConsole').addEventListener('click', () => togglePreviewConsole(false));
  $('btnClearConsole').addEventListener('click', () => { consoleLogs = []; renderConsole(); toast('控制台已清空', { duration: 1100 }); });

  // Plugins
  $('btnPluginDocs').addEventListener('click', openPluginDocs);
  $('btnPluginInstall').addEventListener('click', () => $('pluginFile').click());
  $('pluginFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 300 * 1024) { toast('插件文件过大（上限 300KB）', { type: 'error' }); return; }
    const code = await file.text();
    const res = await pluginHost.installFromCode(code);
    if (!res.ok && !pluginHost.active.has(res.id)) toast(res.error || '插件安装失败', { type: 'error' });
    renderPlugins(); renderCodeToolbar();
  });

  // Settings page: Esc to close (sub-pages above settings handle Esc first)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if ($('terminalPage')?.classList.contains('open') && !document.querySelector('#sheetLayer .sheet-wrap.open')) {
      e.preventDefault();
      closeTerminalSheet();
      return;
    }
    if ($('toolsPage')?.classList.contains('open') || $('creditsPage')?.classList.contains('open') || $('pluginDocsPage')?.classList.contains('open')) return;
    if ($('settingsPage')?.classList.contains('open')) {
      e.preventDefault();
      settingsHandleBack();
    }
  });

  // Global resize
  window.addEventListener('resize', debounce(() => {
    if (rulerState.open) drawVisualRuler();
    if (isFitOpen()) layoutFitDevice();
    if (state.view === 'visual') visual?._fit();
    const active = isSplitActive();
    $('codeBody')?.classList.toggle('split', active);
    if (active) { refreshSplitPreview(); editor?.layout(); }
    if (state.view === 'code') renderCodeToolbar();
    if (isDesktopShell() && state.view === 'code') renderMobileTree();
    syncDesktopShell();
  }, 150));

  // Keyboard shortcuts (desktop)
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveNow(true); }
    else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openCommandPalette(); }
    else if (mod && e.key.toLowerCase() === 'p') { e.preventDefault(); if (state.project) navigate('preview'); }
    // VS Code tab shortcuts: Ctrl+Tab / Ctrl+Shift+Tab cycle, Ctrl+W closes the active tab
    else if (mod && e.key === 'Tab') { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); }
    else if (mod && !e.shiftKey && e.key.toLowerCase() === 'w') {
      if (state.view === 'code' && state.activeFile) { e.preventDefault(); closeTab(state.activeFile); }
    }
  });

  // Prevent accidental pull-to-refresh / navigation loss when dirty
  window.addEventListener('beforeunload', (e) => {
    if (state.dirty) { try { persistProject.flush?.(); } catch { /* */ } }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.dirty) persistProject.flush?.();
  });
}

/* ==========================================================================
   Desktop shell (VS Code-style activity bar / explorer / status bar)
   ========================================================================== */

function syncDesktopShell() {
  const act = $('vsActivity');
  if (act) {
    act.querySelectorAll('.vs-act[data-view]').forEach((btn) => {
      const on = btn.dataset.view === state.view;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-current', on ? 'page' : 'false');
    });
  }
  const projName = state.project ? state.project.name : '';
  if ($('vsSideProject')) $('vsSideProject').textContent = projName;
  if ($('vsStatusProject')) $('vsStatusProject').textContent = projName || '未打开项目';
  const savedSrc = $('stSaved');
  if ($('vsStatusSaved') && savedSrc) {
    $('vsStatusSaved').textContent = savedSrc.textContent;
    $('vsStatusSaved').className = 'vs-status-item ' + (savedSrc.className || '');
  }
  if ($('vsStatusCursor') && $('stCursor')) $('vsStatusCursor').textContent = $('stCursor').textContent;
  if ($('vsStatusLang') && $('stLang')) $('vsStatusLang').textContent = $('stLang').textContent;
  const layer = $('mDrawerLayer');
  if (layer && isDesktopShell()) layer.setAttribute('aria-hidden', state.view === 'code' ? 'false' : 'true');
}

function initDesktopShell() {
  if (!window.MutationObserver) { syncDesktopShell(); return; }
  const obs = new MutationObserver(() => syncDesktopShell());
  ['stCursor', 'stLang', 'stSaved', 'topProjectName'].forEach((id) => {
    const el = $(id);
    if (el) obs.observe(el, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  });
  syncDesktopShell();
}

/* ==========================================================================
   Boot
   ========================================================================== */

async function boot() {
  registerCustomEditorFonts(state.settings.editorFonts || []);
  initAboutPage();
  initCreditsPage();
  initToolsPage();
  initProvidersPage();
  applyThemeNow();
  decorateStaticIcons();
  renderQuickActions();

  // Preview hosts
  previewHost = new PreviewHost($('previewFrame'), {
    name: 'preview',
    onConsole: (level, text) => addConsoleLine(level, text),
    onReady: () => addConsoleLine('sys', `预览已更新 · ${state.previewPath || effectivePreviewPath(state.project) || 'index.html'}`, { sys: true }),
    onExternalLink: (url) => openExternalUrl(url),
    onLoading: () => showPreviewLoading('preview'),
    onLoaded: () => hidePreviewLoading('preview', { delay: 80 }),
  });
  splitHost = new PreviewHost($('splitFrame'), {
    name: 'split',
    onExternalLink: (url) => openExternalUrl(url),
    onLoading: () => showPreviewLoading('split'),
    onLoaded: () => hidePreviewLoading('split', { delay: 80 }),
  });

  // Editor (load local Monaco asynchronously)
  initEditorHost();

  // Plugin host needs app bridge
  const appBridge = {
    getProject: () => state.project,
    getActiveFile: () => state.activeFile,
    getEditorValue: () => (editorReady && editor ? editor.getValue() : (state.activeFile ? state.project?.files?.[state.activeFile] ?? '' : '')),
    setEditorValue: (v) => { if (state.activeFile) updateFile(state.activeFile, v, { source: 'plugin' }); },
    editorInsertText: (t) => { if (editorReady) editor.insertText(t); else if (state.activeFile) updateFile(state.activeFile, (state.project.files[state.activeFile] || '') + t, { source: 'plugin' }); },
    editorInsertHtml: (html, opts = {}) => {
      const path = state.activeFile;
      if (!path || !/\.html?$/i.test(path)) { toast('请先在「代码」中打开一个 HTML 文件', { type: 'error' }); return false; }
      if (!editorReady) return false;
      const cur = editor.getValue();
      if (opts.at === 'smart') {
        const idx = cur.toLowerCase().lastIndexOf('</body>');
        const pos = idx >= 0 ? idx : cur.length;
        const needsNl = idx >= 0 && cur[idx - 1] !== '\n';
        editor.insertAt((needsNl ? '\n' : '') + html.trim() + '\n', pos);
      } else {
        editor.insertText(html);
      }
      return true;
    },
    openFile: (path) => { setActiveFile(path); navigate('code'); },
    formatActive: () => doFormat(),
    refreshPreview: () => { refreshAfterExternalChange(); },
    updateFile: (path, content, opts) => updateFile(path, content, { ...opts, source: opts?.fromPlugin ? 'plugin' : opts?.source }),
    createFile: (path, content, opts) => createFile(path, content, { ...opts, silent: opts?.silent ?? !!opts?.fromPlugin }),
    deleteFile: (path, opts) => deleteFile(path, { ...opts, silent: opts?.silent ?? !!opts?.fromPlugin }),
    runAI: (prompt, opts) => ai.ask(prompt, opts),
    getSettings: () => state.settings,
    onCommandsChanged: () => { if (state.view === 'code') renderCodeToolbar(); },
    onPluginsChanged: () => { if (state.view === 'plugins') renderPlugins(); if (state.view === 'code') renderCodeToolbar(); if (ai?.open) ai.renderQuick(); },
  };
  pluginHost = new PluginHost(appBridge);
  window.__webneoPlugins = pluginHost;

  // Visual editor
  initVisual();

  // AI assistant
  ai = new AIAssistant({
    sheet: $('aiSheet'), backdrop: $('aiBackdrop'), messages: $('aiMessages'),
    input: $('aiInput'), sendBtn: $('aiSend'), closeBtn: $('aiCloseBtn'), settingsBtn: $('aiSettingsBtn'),
    modelLabel: $('aiModelLabel'), modelSwitch: $('aiModelSwitch'), modelChev: $('aiModelChev'), usageLabel: $('aiUsageLabel'),
    menuBtn: $('aiMenuBtn'), convDrawer: $('aiConvDrawer'), convScrim: $('aiConvScrim'),
    convNew: $('aiConvNew'), convList: $('aiConvList'), convScope: $('aiConvScope'), convHint: $('aiConvHint'),
    drawerAgent: $('aiDrawerAgent'), modelMenu: $('aiModelMenu'), footnote: $('aiFootnote'),
  }, {
    getSettings: () => state.settings,
    saveSettings: () => saveSettings(state.settings),
    getProject: () => state.project,
    getProjectById: (id) => state.projects.find((p) => p.id === id) || null,
    getProjects: () => state.projects,
    getActiveFile: () => state.activeFile,
    setAiActiveModel: (profileId, model) => {
      const aiState = state.settings.ai;
      const p = (aiState.profiles || []).find((x) => x.id === profileId);
      if (!p || p.enabled === false) return null;
      aiState.activeProfileId = p.id;
      if (model) {
        if (!Array.isArray(p.models) || !p.models.length) p.models = [model];
        if (!p.models.includes(model)) p.models.push(model);
        p.model = model;
      }
      syncAiLegacyFields();
      saveSettings(state.settings);
      return p;
    },
    aiWriteProjectFile: async (projectId, path, content) => {
      const target = state.projects.find((x) => x.id === projectId);
      if (!target) return false;
      target.files = target.files || {};
      target.files[path] = content;
      target.updatedAt = Date.now();
      if (!target.entry || target.files[target.entry] === undefined) {
        try { target.entry = pickEntry(target.files, target.entry); } catch { /* */ }
      }
      await saveProject(target);
      if (state.view === 'projects') renderProjects();
      return true;
    },
    aiDeleteProjectFile: async (projectId, path) => {
      const target = state.projects.find((x) => x.id === projectId);
      if (!target || !target.files || target.files[path] === undefined) return false;
      delete target.files[path];
      target.openTabs = (target.openTabs || []).filter((f) => f !== path);
      target.updatedAt = Date.now();
      await saveProject(target);
      if (state.view === 'projects') renderProjects();
      return true;
    },
    /** Persist a project that the AI touched while another one is open. */
    saveProjectById: async (id) => {
      const target = state.projects.find((x) => x.id === id);
      if (!target) return false;
      await saveProject(target);
      if (state.view === 'projects') renderProjects();
      return true;
    },
    refreshActiveFile: (id, path) => {
      if (!state.project || state.project.id !== id) return;
      if (state.activeFile !== path || !editorReady || !editor) return;
      try { editor.setValue(state.project.files?.[path] ?? ''); } catch { /* ignore */ }
    },
    updateFile: (path, content, opts) => updateFile(path, content, { ...opts, source: 'ai' }),
    createFile: (path, content, opts) => createFile(path, content, { ...opts, silent: true }),
    deleteFile: (path, opts) => deleteFile(path, { ...opts, silent: true }),
    openFile: (path) => { setActiveFile(path); },
    navigate: (v) => navigate(v),
    saveAiHistory: (history) => { if (state.project) { state.project.aiHistory = history; persistProject(); } },
    openAiSettings: () => { ai?.hide(); openSettingsPage('ai'); },
    getPluginAiTools: () => pluginHost.getAiTools(),
    getPluginQuickActions: () => pluginHost.getAiQuickActions(),
    confirmAiAction: (info) => confirmAiAction(info),
    aiBuildProject: (projectId, format) => runAiProjectBuild(projectId, format),
    aiHttpRequest: (opts) => aiHttpRequest(opts),
  });
  // Decrypt stored API keys BEFORE any UI/boot write can touch settings. This closes the race where
  // an update/relaunch wrote settings while the key was still locked and appeared "reset to empty".
  try {
    window.__webneoVaultUnlocked = !!(await unlockSettingsSecrets(state.settings));
    await secretsSettled();
  } catch (e) {
    window.__webneoVaultUnlocked = false;
    console.warn('[WebNeo] unlock secrets failed', e);
  }
  ai.init();
  window.__webneoAI = ai;
  try { ai.updateHeader(); } catch { /* */ }

  bindEvents();
  initDesktopShell();

  // Load plugins + projects in parallel
  try { await pluginHost.init(); } catch (e) { console.warn('plugin init failed', e); }
  await loadProjects();
  navigate('projects');
  renderFileTabs();
  renderCodeToolbar();
  renderMobileBar();
  initFitModal();
  updateSavedStatus();
  ai.setScope(state.project?.id || null);
  updateConsoleBadge();

  // 自定义导入字体：先恢复 FontFace 再初始化 Monaco，避免按回退字体测宽
  try { await loadCustomEditorFonts(state.settings.editorFonts || []); } catch (e) { console.warn('custom fonts load failed', e); }
  registerCustomEditorFonts(state.settings.editorFonts || []);
  // Initial Monaco load (finishes in background)
  const editorPromise = ensureEditor().catch(() => {});
  const timeout = new Promise((r) => setTimeout(r, 1400));
  await Promise.race([editorPromise, timeout]);
  $('boot')?.classList.add('done');
  setTimeout(() => $('boot')?.remove(), 700);

  // 打开应用后自动检查更新：发现新版本才弹窗；已是最新或检查失败保持静默
  setTimeout(() => { checkForUpdates({ manual: false }).catch(() => {}); }, 1200);

  // Service worker for offline PWA (only meaningful over http/https, not inside a sandboxed preview)
  // Native shell already ships its assets locally; a service worker there would only risk serving
  // stale scripts after an app update (older builds did register one — drop it if present).
  if (Host.native && 'serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
  }
  if (!Host.native && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol) && window.self === window.top) {
    const registerSW = () => navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW registration skipped:', e.message));
    if (document.readyState === 'complete') registerSW(); else window.addEventListener('load', registerSW);
  }
}

/* ==========================================================================
   Native shell integration (Android WebView / hardware back button)
   ========================================================================== */
window.__webneoBack = function () {
  try {
    if ($('imageViewer')?.classList.contains('open')) { closeImagePreview(); return true; }
    if (svgPreviewOpen) { svgPreviewOpen = false; revokeSvgPreviewUrl(); syncSvgUi(); return true; }
    if ($('pluginDocsPage')?.classList.contains('open')) { closePluginDocs(); return true; }
    if ($('toolsPage')?.classList.contains('open')) { closeToolsPage(); return true; }
    if ($('creditsPage')?.classList.contains('open')) { closeCreditsPage(); return true; }
    if ($('settingsPage')?.classList.contains('open')) { settingsHandleBack(); return true; }
    if ($('aboutPage')?.classList.contains('open')) { closeAboutPage(); return true; }
    if (rulerState.open) { closeVisualRuler(); return true; }
    if (ai && ai.handleBack?.()) { return true; }
    if (ai && ai.open) { ai.hide(); return true; }
    if (isFitOpen()) { closeFitModal(); return true; }
    const openSheetEl = document.querySelector('#sheetLayer .sheet-wrap.open');
    if (openSheetEl) {
      const btn = openSheetEl.querySelector('.sheet-close') || openSheetEl.querySelector('.sheet-backdrop');
      if (btn) { btn.click(); return true; }
    }
    if ($('terminalPage')?.classList.contains('open')) { closeTerminalSheet(); return true; }
    if (drawerOpen()) { closeMobileDrawer(); return true; }
    if (state.view !== 'projects') { navigate('projects'); return true; }
    if (state.project && state.activeFile && state.activeFile !== state.project.entry && state.view === 'projects') {
      setActiveFile(state.project.entry);
      return true;
    }
    return false;
  } catch (e) { return false; }
};
window.__webneoFit = { open: openFitModal, close: closeFitModal, state: fitState, layout: layoutFitDevice };
window.__webneoPreviewMenu = openPreviewMenu;
window.__webneoVersion = APP_VERSION;
if (Host.native) document.documentElement.dataset.platform = 'android';
window.__webneoHostApi = Host;

boot().catch((e) => {
  console.error('[WebNeo] boot failed:', e);
  const tip = $('bootTip');
  if (tip) tip.textContent = '启动失败：' + (e?.message || e);
});