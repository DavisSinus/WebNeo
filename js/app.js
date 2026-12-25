// WebNeo · application bootstrap & orchestration
import { icon } from './icons.js';
import { applyTheme, isDarkMode, prefersDark } from './md3.js';
import {
  loadSettings, saveSettings, db, listProjects, saveProject, createProject, normalizeProject,
  exportAllData, uid, debounce, DEFAULT_SEED,
} from './store.js';
import { TEMPLATES, getTemplate } from './templates.js';
import {
  esc, toast, openSheet, actionSheet, confirmDialog, promptDialog, relTime, formatBytes,
  fileLang, fileKind, fileIconName, copyText, download, closeSheets,
} from './ui.js';
import { EditorHost } from './editor.js';
import { PreviewHost, buildPreviewHtml, buildStandaloneHtml, DEVICES, DEVICE_PROFILES, fitDevice, emptyPreviewHtml } from './preview.js';
import { VisualEditor } from './visual.js';
import { PluginHost, renderPluginsUI, openPluginDocs, openPluginEditor, openPluginSource, BUILTIN_PLUGINS } from './plugins.js';
import { AIAssistant, chatCompletion } from './ai.js';
import { buildWebAppZip, downloadWebApp, exportProjectJson, parseImportedFile } from './build.js';
import { buildProjectApk, downloadApk } from './apk.js';
import {
  MANIFEST_NAME, WEBAPP_SOURCE_DIR, createWebappManifest, readWebappManifest, writeWebappManifest,
  scaffoldWebappFiles, flattenWebappProject, webappEntryPath, isValidPackageName,
} from './manifest.js';
import { unzipBytes, entriesToFiles, stripCommonRoot } from './zip-import.js';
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
  collapsedDirs: new Set(),
  rootCollapsed: false,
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
  editor?.setTheme(res.dark);
  try { window.WebNeoAndroid?.setTheme?.(res.dark ? 'dark' : 'light'); } catch { /* web build */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', res.scheme['surface-container']);
}
const COMPACT_QUERY = '(max-width: 899px), (pointer: coarse) and (max-width: 1366px)';
/** 手机端布局（含平板）：真正的桌面端才走双栏/顶栏那套 */
function isCompactLayout() {
  try { return window.matchMedia(COMPACT_QUERY).matches; } catch { return window.innerWidth <= 899; }
}

if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (state.settings.themeMode === 'system') applyThemeNow();
  });
}

/* ==========================================================================
   Saving helpers
   ========================================================================== */

const persistProject = debounce(async () => {
  const project = state.project;
  if (!project) return;
  state.saving = true;
  updateSavedStatus();
  try {
    await saveProject(project);
    // keep in-memory list in sync
    const idx = state.projects.findIndex((p) => p.id === project.id);
    if (idx >= 0) state.projects[idx] = project; else state.projects.unshift(project);
    if (state.project === project) {
      state.dirty = false; state.saving = false;
      state.dirtyFiles.clear();
      updateTabDirtyUI();
    }
    updateSavedStatus();
    if (drawerOpen()) renderMobileTree();
    pluginHost?.dispatchHooks('save', { project });
  } catch (e) {
    state.saving = false;
    updateSavedStatus();
    toast('保存失败：' + (e.message || e), { type: 'error' });
  }
}, 450);

function markDirty() {
  state.dirty = true;
  updateSavedStatus();
  if (drawerOpen()) renderMobileTree();
  persistProject();
}

function updateSavedStatus() {
  const el = $('stSaved');
  if (!el) return;
  if (!state.settings.autoSave) { el.textContent = state.dirty ? '未保存 · Ctrl+S' : '已保存'; el.className = state.dirty ? 'dirty' : ''; return; }
  if (state.saving) { el.textContent = '保存中…'; el.className = 'saving'; }
  else if (state.dirty) { el.textContent = '未保存'; el.className = 'dirty'; }
  else { el.textContent = '已保存'; el.className = ''; }
}

function saveNow(showToast = false) {
  persistProject.flush?.();
  if (showToast) toast('项目已保存', { type: 'success', duration: 1400 });
}

/* ==========================================================================
   View routing
   ========================================================================== */

function navigate(view) {
  const allowed = ['projects', 'code', 'preview', 'visual', 'plugins'];
  if (!allowed.includes(view)) view = 'projects';
  if (view !== 'projects' && view !== 'plugins' && !state.project) {
    toast('请先新建或打开一个项目');
    view = 'projects';
  }
  state.view = view;
  $('app').dataset.view = view;
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === view));
  const nav = $('bottomNav');
  const tabs = [...nav.querySelectorAll('md-navigation-tab')];
  const idx = tabs.findIndex((t) => t.dataset.view === view);
  if (idx >= 0) {
    tabs.forEach((t, i) => { t.active = i === idx; });
    try { nav.activeIndex = idx; } catch { /* */ }
  }
  if (view === 'projects') renderProjects();
  if (view === 'code') { ensureEditor(); applySplit(); if (isSplitActive()) refreshSplitPreview(); editor?.layout(); renderCodeToolbar(); }
  if (view === 'preview') { refreshPreview(); requestAnimationFrame(() => fitPreview()); }
  if (view === 'visual') { requestAnimationFrame(() => { visual?.init(); visual?.render(); }); }
  if (view === 'plugins') renderPlugins();
  if (view !== 'code') $('codeBody')?.classList.remove('split');
  if (view !== 'code') closeMobileDrawer();
  renderMobileBar();
  if (view === 'code') requestAnimationFrame(() => { editor?.layout(); });
}

/* ==========================================================================
   Project management
   ========================================================================== */

async function loadProjects() {
  state.projects = (await listProjects()).map(normalizeProject).filter(Boolean);
  if (!state.projects.length) {
    // First launch: seed a starter project so every feature is immediately explorable.
    const tpl = getTemplate('material-you');
    const p = createProject({
      name: '我的第一个网页',
      description: 'Material You 模板 · 试试预览、可视化编辑和 AI 助手',
      files: { ...tpl.files }, entry: 'index.html', icon: 'palette',
    });
    await saveProject(p);
    state.projects = [p];
  }
  const savedId = state.settings.activeProjectId;
  // null means the user explicitly exited the project — stay on the home list.
  const initial = savedId === null ? null : (state.projects.find((p) => p.id === savedId) || state.projects[0]);
  state.project = initial || null;
  if (state.project) {
    applyProjectTabs(state.project);
    state.settings.activeProjectId = state.project.id;
    saveSettings(state.settings);
    ai?.setHistory(state.project.aiHistory || []);
    updateTopProject();
  }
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
  state.project = p;
  applyProjectTabs(p);
  state.settings.activeProjectId = p.id;
  saveSettings(state.settings);
  updateTopProject();
  ai?.setHistory(p.aiHistory || []);
  // reset editor models for the new project
  if (editor) { editor.reset(); editorReady && syncEditorFile(); }
  renderProjects();
  renderFileTabs();
  renderCodeToolbar();
  state.visualRenderedFor = null;
  pluginHost?.dispatchHooks('projectOpen', { project: p });
  if (editorReady) {
    ensureLspForProject(p);
    warmLspModels(p);
    setTimeout(() => { paintProblemsChip(); }, 1200);
  }
  if (go) navigate('code');
}

function setActiveFile(path, { focus = false } = {}) {
  if (!state.project || state.project.files[path] === undefined) return;
  if (!state.openTabs.includes(path)) state.openTabs.push(path);
  state.activeFile = path;
  syncEditorFile({ focus });
  renderFileTabs();
  updateLangStatus();
  ensureLspFor(path).then((ok) => { if (ok) { refreshModelDiagnostics(path); setTimeout(refreshProblemsChip, 800); } });
  persistTabs();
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
    if (!['html', 'css', 'javascript', 'typescript', 'json'].includes(fileLang(path))) continue;
    try { editor.ensureModel(path, content); } catch { /* */ }
  }
}

/** 新文件 / 非活动文件：保证有 Monaco 模型，语言服务的后台诊断才覆盖得到 */
function ensureLspModel(path, content) {
  if (!editorReady || !editor || !state.project) return;
  if (!['html', 'css', 'javascript', 'typescript', 'json'].includes(fileLang(path))) return;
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
  if (opts.source === 'visual') pluginHost?.dispatchHooks('visualCommit', { project: state.project, path });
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
    state.project.entry = Object.keys(files).find((f) => /\.html?$/i.test(f)) || 'index.html';
  }
  renderFileTabs();
  markDirty();
  schedulePreviewSync();
  if (!opts.silent) toast(`已删除 ${path}`);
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
  },
  webapp: {
    label: 'WebApp项目', icon: 'android',
    hint: 'WebApp项目：前端源码放在 native/ 子目录，根目录生成 WebappManifest.json，可直接编译为 Android APK。',
  },
};

const createState = { type: 'web', template: 'blank' };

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
  $('cpPkgField').hidden = !isApp;
  $('cpHint').textContent = t.hint;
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
  $('cpName').value = '我的应用';
  $('cpAppName').value = '我的应用';
  $('cpPkg').value = slugifyPackage('我的应用');
  $('cpTypeMenu').hidden = true;
  createTypeUI();
  page.classList.add('open');
  page.setAttribute('aria-hidden', 'false');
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
  page.classList.remove('open');
  page.setAttribute('aria-hidden', 'true');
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
  const content = `<div class="tpl-list">${TEMPLATES.map((t) => `
    <button class="tpl-card ${t.id === createState.template ? 'on' : ''}" data-tpl="${t.id}">
      <span class="tpl-ic" style="background:${t.accent}">${icon(t.icon)}</span>
      <span class="tpl-info"><span class="tpl-name">${esc(t.name)}</span><span class="tpl-desc">${esc(t.desc)}</span></span>
      <span class="tpl-arrow">${icon(t.id === createState.template ? 'check' : 'chevron_right')}</span>
    </button>`).join('')}</div>`;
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
  const appName = $('cpAppName').value.trim() || name;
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
    let files;
    let entry = 'index.html';
    if (type === 'webapp') {
      files = scaffoldWebappFiles(tpl.files, WEBAPP_SOURCE_DIR);
      entry = `${WEBAPP_SOURCE_DIR}/index.html`;
      files[MANIFEST_NAME] = JSON.stringify(createWebappManifest({
        appName, packageName: pkg, versionName: '1.0', versionCode: 1,
        webSourcePath: WEBAPP_SOURCE_DIR, entryFileName: 'index.html',
      }), null, 2) + '\n';
    } else {
      files = { ...tpl.files };
    }
    const project = createProject({
      name, description: tpl.desc, files, entry,
      icon: type === 'webapp' ? 'android' : tpl.icon,
      appType: type, appName, packageName: type === 'webapp' ? pkg : '',
      versionName: '1.0', versionCode: 1,
      webSourcePath: type === 'webapp' ? WEBAPP_SOURCE_DIR : '',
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
    const { files: rawFiles, skipped } = entriesToFiles(entries);
    let files = stripCommonRoot(rawFiles);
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
    if (!entry) entry = files['index.html'] !== undefined ? 'index.html' : (Object.keys(files).find((f) => /(^|\/)index\.html?$/i.test(f)) || Object.keys(files).find((f) => /\.html?$/i.test(f)) || '');
    if (!entry) { toast('压缩包里没有 HTML 入口文件', { type: 'error' }); return; }
    const project = createProject({
      name: manifest?.appName || baseName,
      description: `从 ${file.name} 导入`,
      files, entry,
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
    const extra = skipped.length ? `，已跳过 ${skipped.length} 个二进制文件` : '';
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

function projectKindMeta(p) {
  if (isWebAppProject(p)) return { tag: 'APP', icon: 'android', cls: 'k-app' };
  const files = Object.keys(p.files || {}).map((f) => f.toLowerCase());
  const has = (ext) => files.some((f) => f.endsWith(ext));
  if (has('.html') || has('.htm') || !files.length) return { tag: 'WEB', icon: 'language', cls: 'k-web' };
  if (has('.js') || has('.mjs')) return { tag: 'JS', icon: 'javascript', cls: 'k-js' };
  if (has('.css')) return { tag: 'CSS', icon: 'palette', cls: 'k-css' };
  if (has('.json')) return { tag: 'JSON', icon: 'data_object', cls: 'k-json' };
  return { tag: 'TEXT', icon: 'description', cls: 'k-txt' };
}

function projectPkg(p) {
  const raw = String(p.id || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
  return 'webneo.' + (raw.slice(-6) || 'app');
}

function formatMonthDay(ts) {
  const d = new Date(ts || Date.now());
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

function sortedProjects() {
  const q = (state.projectQuery || '').trim().toLowerCase();
  let list = [...state.projects];
  if (q) list = list.filter((p) => `${p.name || ''} ${p.description || ''}`.toLowerCase().includes(q));
  const mode = state.projectSort || 'recent';
  list.sort((a, b) => {
    if (mode === 'name') return String(a.name || '').localeCompare(String(b.name || ''), 'zh');
    if (mode === 'size') return projectSize(b) - projectSize(a);
    return (b.updatedAt || 0) - (a.updatedAt || 0);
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
    const count = Object.keys(p.files || {}).length;
    const meta = projectKindMeta(p);
    const isApp = meta.cls === 'k-app';
    return `<article class="project-card ${isActive ? 'active' : ''} ${isApp ? 'is-app' : ''}" data-open="${esc(p.id)}" role="button" tabindex="0">
      <span class="pc-accent ${meta.cls}"></span>
      <span class="pc-icon ${meta.cls}">${icon(meta.icon)}</span>
      <div class="pc-title-wrap">
        <div class="pc-name">${esc(p.name)}</div>
        <div class="pc-meta">
          <span class="pc-tag">${meta.tag}</span>
          <span class="pc-pkg">${esc(projectPkg(p))}</span>
        </div>
        <div class="pc-extra">
          ${isActive ? '<span class="pc-chip badge">当前打开</span>' : ''}
          <span class="pc-chip">${icon('description')}${count} 个文件</span>
          <span class="pc-chip">${icon('memory')}${formatBytes(projectSize(p))}</span>
        </div>
      </div>
      <div class="pc-side">
        <button class="icon-btn sm pc-info" data-more="${esc(p.id)}" aria-label="项目操作" title="项目操作">${icon('info')}</button>
        <span class="pc-date">${formatMonthDay(p.updatedAt)}</span>
      </div>
    </article>`;
  }).join('');
  grid.querySelectorAll('[data-open]').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-more]')) return;
      openProject(card.dataset.open, { go: true });
    });
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter') openProject(card.dataset.open, { go: true }); });
  });
  grid.querySelectorAll('[data-more]').forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    openProjectMenu(btn.dataset.more);
  }));
}

function openProjectMenu(id) {
  const p = state.projects.find((x) => x.id === id);
  if (!p) return;
  actionSheet(p.name, [
    { icon: 'code', label: '打开并编辑', desc: `${Object.keys(p.files).length} 个文件`, onClick: () => openProject(id, { go: true }) },
    { icon: 'design_services', label: '打开可视化编辑', onClick: async () => { await openProject(id, { go: false }); navigate('visual'); } },
    ...(isWebAppProject(p) ? [{ icon: 'android', label: '编译为 APK', desc: '在浏览器内直接编译安装包', onClick: async () => { await openProject(id, { go: false }); openPackageSheet(); } }] : []),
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
      if (state.project?.id === id) {
        if (state.projects.length) await openProject(state.projects[0].id, { go: false });
        else { state.project = null; state.activeFile = null; editor?.reset(); ai?.setHistory([]); updateTopProject(); }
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

function binaryBlob(path) {
  const rec = binariesOf(state.project)[path];
  if (!rec) return null;
  return base64ToBlob(rec.b64, rec.mime);
}

function binaryKind(path) {
  const ext = String(path).split('.').pop().toLowerCase();
  if (ext === 'apk') return 'apk';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext)) return 'image';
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

async function putBinary(path, blob) {
  if (!state.project) return null;
  const b64 = await blobToBase64(blob);
  state.project.binaries = {
    ...binariesOf(state.project),
    [path]: { mime: blob.type || 'application/octet-stream', size: blob.size, b64 },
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
 * Hand an APK to the Android device: save it into the app-private build/ directory via the
 * bridge, then open the system package installer through the app's own ContentProvider.
 * In a plain browser we fall back to a normal download (browsers cannot launch installers).
 */
async function installApkBlob(blob, filename) {
  const bridge = window.WebNeoAndroid;
  if (bridge && typeof bridge.installApk === 'function') {
    const b64 = await blobToBase64(blob);
    try {
      bridge.saveFile(filename, b64, 'application/vnd.android.package-archive');
    } catch (err) {
      console.warn('[WebNeo] saveFile failed', err);
    }
    setTimeout(() => {
      try { bridge.installApk(filename); } catch (err) { toast('无法启动安装：' + (err && err.message ? err.message : err), { type: 'error' }); }
    }, 700);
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
    await editor.init({ fontSize: state.settings.fontSize, tabSize: state.settings.tabSize, wordWrap: state.settings.wordWrap });
    editor.setTheme(isDarkMode(state.settings.themeMode));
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
  const order = { html: 0, css: 1, js: 2, json: 3, md: 4, svg: 5, txt: 6 };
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
    + `<button class="file-tab-add" id="tabAddBtn" aria-label="新建文件" title="新建文件">${icon('add')}</button>`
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

  host.querySelector('#tabAddBtn')?.addEventListener('click', async () => {
    const path = await promptNewFileName();
    if (path) createFile(path.trim(), defaultContentForExt(path));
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
  const names = { html: 'HTML', css: 'CSS', ts: 'JS/TS', json: 'JSON' };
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
      subtitle: 'HTML · CSS · JavaScript 本地语言服务',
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

function refreshPreview({ silent = false } = {}) {
  if (!previewHost) return;
  if (!state.project) { $('previewFrame').srcdoc = emptyPreviewHtml(); return; }
  consoleLogs = [];
  renderConsole();
  fitPreview();
  pluginHost?.dispatchHooks('preview', { project: state.project, mode: 'preview' });
  previewHost.render(state.project, { mode: 'preview', htmlPath: state.project.entry, transforms: currentTransforms() });
  if (isFitOpen()) renderFitPreview();
  if (!silent) { /* console 'sys' line is appended on ready */ }
}

function refreshSplitPreview() {
  if (!splitHost || !state.project) return;
  const note = $('splitNote');
  if (note) note.textContent = state.project.entry;
  splitHost.render(state.project, { mode: 'preview', htmlPath: state.project.entry, transforms: currentTransforms() });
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

/** 预览页：网页直接铺满预览区（已去掉手机边框），只更新角落的尺寸提示。 */
function fitPreview() {
  const stage = $('previewStage');
  if (!stage || !stage.clientWidth) return;
  const sizeEl = $('stageSize');
  if (sizeEl) sizeEl.textContent = `${stage.clientWidth}×${stage.clientHeight}`;
}

/* ------------------------------ 预览菜单 ------------------------------ */

function openPreviewMenu() {
  const total = consoleLogs.filter((l) => !l.sys).length;
  const errs = consoleLogs.filter((l) => l.level === 'error').length;
  actionSheet('预览菜单', [
    {
      icon: 'terminal',
      label: '查看控制台',
      desc: total ? `${total} 条输出${errs ? ` · ${errs} 个错误` : ''}` : '查看 console 输出与页面报错',
      onClick: () => togglePreviewConsole(true),
    },
    {
      icon: 'refresh',
      label: '刷新',
      desc: '重新加载当前预览',
      onClick: () => { refreshPreview(); toast('预览已刷新', { duration: 1200 }); },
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
  ]);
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
    htmlPath: state.project.entry,
    transforms: currentTransforms(),
    device: cfg.key,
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
    },
    bridge: {
      getProject: () => state.project,
      getHtmlPath: () => state.project?.entry,
      getSourceHtml: () => state.project?.files?.[state.project?.entry] ?? '',
      setHtml: (html, opts = {}) => {
        if (!state.project) return;
        const path = state.project.entry;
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
  const manifest = readWebappManifest(p.files);
  const isWebApp = p.appType === 'webapp' || !!manifest;
  const defaultPkg = manifest?.packageName || p.packageName || `com.example.${(String(p.id || 'app').replace(/[^a-z0-9]/gi, '').slice(-5) || 'app').toLowerCase()}`;
  const defaultApp = manifest?.appName || p.appName || p.name;
  const defaultVer = manifest?.versionName || p.versionName || '1.0';
  const defaultCode = manifest?.versionCode || p.versionCode || 1;
  let defaultEntry = manifest ? webappEntryPath(manifest) : (p.entry || 'index.html');
  if (p.files[defaultEntry] === undefined) defaultEntry = p.entry || 'index.html';
  let minSdk = Number(p.minSdk) || 24;
  let targetSdk = Number(p.targetSdk) || 34;
  let iconChoice = p.iconPath || manifest?.iconPath || '';
  const iconFiles = Object.keys(binariesOf(p)).filter((f) => binaryKind(f) === 'image');

  const sdkOptions = (from, to, current) => {
    const out = [];
    for (let v = from; v <= to; v++) out.push(`<option value="${v}" ${v === Number(current) ? 'selected' : ''}>API ${v}</option>`);
    return out.join('');
  };

  const content = document.createElement('div');
  content.innerHTML = `
    <div class="hint-box" style="margin-bottom:14px">${icon('android')}<span>浏览器内完成 <b>aapt2 → d8 → zipalign → apksigner</b> 全套 Android 编译，产物保存到工程的 <code class="inline-code">build/</code> 目录，可直接安装。</span></div>
    <div class="hint-box" style="margin-bottom:12px;background:color-mix(in srgb, var(--md-sys-color-secondary-container) 55%, transparent)">${icon('info')}<span>${isWebApp
      ? `WebApp 工程：参数来自根目录 <code class="inline-code">WebappManifest.json</code>，源码目录 <code class="inline-code">${esc(manifest?.webSourcePath || WEBAPP_SOURCE_DIR)}/</code>`
      : '纯Web工程：下面填写的包名 / 版本 / 图标会写入本次 APK，并在编译成功后生成 WebappManifest.json'}</span></div>

    <div class="pkg-group">
      <div class="pkg-group-title">${icon('description')}基本信息</div>
      <div class="set-field"><label>应用名称（APK 桌面名称）</label><input class="inp" id="pkgName" maxlength="40" value="${esc(defaultApp)}" placeholder="例如：Aurora 极光笔记"></div>
      <div class="set-field"><label>软件包名（Android applicationId）</label><input class="inp" id="pkgId" maxlength="120" value="${esc(defaultPkg)}" placeholder="com.example.app" spellcheck="false"></div>
      <div class="set-field" style="display:flex;gap:10px">
        <div style="flex:1"><label>版本名称</label><input class="inp" id="pkgVer" maxlength="20" value="${esc(defaultVer)}" placeholder="1.0"></div>
        <div style="width:110px"><label>版本号</label><input class="inp" id="pkgCode" type="number" min="1" max="2100000000" value="${esc(String(defaultCode))}"></div>
      </div>
    </div>

    <div class="pkg-group">
      <div class="pkg-group-title">${icon('image')}启动图标</div>
      <div class="pkg-icon-row">
        <img class="pkg-icon-prev" id="pkgIconPrev" alt="应用图标" src="${new URL('../icons/icon-192.png', import.meta.url).href}">
        <div class="pkg-icon-meta">
          <b id="pkgIconName">${esc(iconChoice || 'WebNeo 默认图标')}</b>
          <span>${iconChoice ? '来自工程文件' : '内置 WebNeo 图标（5 个密度自动生成）'}</span>
          <button type="button" class="btn btn-tonal btn-sm" id="pkgIconPick">${icon('image')}<span>选择图标</span></button>
        </div>
      </div>
    </div>

    <div class="pkg-group">
      <div class="pkg-group-title">${icon('android')}SDK 版本</div>
      <div class="set-field" style="display:flex;gap:10px">
        <div style="flex:1"><label>最低 SDK（minSdk）</label><select class="inp pkg-select" id="pkgMinSdk">${sdkOptions(24, 34, minSdk)}</select></div>
        <div style="flex:1"><label>目标 SDK（targetSdk）</label><select class="inp pkg-select" id="pkgTargetSdk">${sdkOptions(24, 35, targetSdk)}</select></div>
      </div>
      <p class="pkg-note">最低支持 Android 7.0（API 24）——壳的 dex 按 API 24 编译；targetSdk 建议 34 及以上。</p>
    </div>

    <div class="hint-box" style="background:color-mix(in srgb, var(--md-sys-color-surface-container-high) 60%, transparent)">${icon('inventory_2')}<span>将打包 <b>${Object.keys(p.files).length}</b> 个源码文件。<br>入口文件：<code class="inline-code">${esc(defaultEntry)}</code><br>输出位置：<code class="inline-code">build/</code><br><span style="opacity:.8">通用 WebView 壳 + 自签名证书（v2 签名）；安装时需允许「安装未知应用」。</span></span></div>

    <div class="pkg-group" style="margin-top:16px">
      <div class="pkg-group-title">${icon('deployed_code')}PWA WebApp（ZIP）</div>
      <div class="set-field"><label>PWA 短名称（主屏幕图标下方，最多 12 字）</label><input class="inp" id="pkgShort" maxlength="12" value="${esc(defaultApp.slice(0, 8))}"></div>
      <div class="set-field"><label>PWA 描述</label><input class="inp" id="pkgDesc" maxlength="120" value="${esc(p.description || '')}" placeholder="一句话介绍这个 WebApp"></div>
      <div class="set-field"><label>PWA 主题色</label>
        <div style="display:flex;gap:10px;align-items:center">
          <input type="color" id="pkgColor" value="${esc(state.settings.seedColor || DEFAULT_SEED)}" style="width:46px;height:40px;border:0;border-radius:12px;background:transparent;padding:0">
          <div class="swatches" style="padding:0">${['#1E8FFF', '#0A84FF', '#2563EB', '#0B57D0', '#0EA5E9', '#00696D', '#7C3AED', '#C2185B'].map((c) => `<button type="button" class="swatch" data-color="${c}" style="--sw:${c};width:30px;height:30px"></button>`).join('')}</div>
        </div>
      </div>
    </div>
    <div id="pkgResult"></div>`;

  // icon source (may be a project binary -> object URL)
  let iconObjectUrl = '';
  const iconPrev = content.querySelector('#pkgIconPrev');
  const refreshIconPreview = () => {
    if (iconObjectUrl) { URL.revokeObjectURL(iconObjectUrl); iconObjectUrl = ''; }
    const host = content.querySelector('#pkgIconPrev');
    const nameEl = content.querySelector('#pkgIconName');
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
  refreshIconPreview();

  content.querySelector('#pkgIconPick')?.addEventListener('click', () => {
    const items = [
      { icon: 'android', label: 'WebNeo 默认图标', desc: '内置图标（推荐）', onClick: () => { iconChoice = ''; refreshIconPreview(); } },
      ...iconFiles.map((f) => ({ icon: 'image', label: f, desc: formatBytes(binariesOf(p)[f].size), onClick: () => { iconChoice = f; refreshIconPreview(); } })),
      { icon: 'upload', label: '上传图片到 icon/', desc: 'PNG / JPG / WebP，建议 512×512', onClick: () => $('iconFile')?.click() },
    ];
    actionSheet('选择应用图标', items);
  });

  content.querySelectorAll('.swatch[data-color]').forEach((b) => b.addEventListener('click', () => {
    content.querySelector('#pkgColor').value = b.dataset.color;
  }));

  async function runPackage(kind, btn) {
    if (btn.dataset.busy) return;
    const name = content.querySelector('#pkgName').value.trim();
    const pkgId = (content.querySelector('#pkgId').value || '').trim();
    const versionName = (content.querySelector('#pkgVer').value || '').trim() || '1.0';
    const versionCode = parseInt(content.querySelector('#pkgCode').value, 10) || 1;
    minSdk = parseInt(content.querySelector('#pkgMinSdk').value, 10) || 24;
    targetSdk = parseInt(content.querySelector('#pkgTargetSdk').value, 10) || 34;
    if (!name) { toast('请填写应用名称', { type: 'error' }); return; }
    if (kind === 'apk' && !isValidPackageName(pkgId)) { toast('软件包名不合法，示例：com.example.app', { type: 'error' }); return; }
    if (targetSdk < minSdk) { toast('目标 SDK 不能低于最低 SDK', { type: 'error' }); return; }
    btn.dataset.busy = '1';
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `${icon('sync')}<span>${kind === 'apk' ? '正在编译 APK…' : '正在打包…'}</span>`;
    try {
      if (state.dirty) persistProject.flush?.();
      pluginHost.dispatchHooks('package', { project: state.project });
      const resultEl = content.querySelector('#pkgResult');
      let result;
      if (kind === 'apk') {
        const webSourcePath = isWebApp ? (manifest?.webSourcePath || WEBAPP_SOURCE_DIR) : '';
        const prefix = webSourcePath ? webSourcePath + '/' : '';
        const entryFileName = defaultEntry.startsWith(prefix) ? defaultEntry.slice(prefix.length) : defaultEntry;
        const iconBlob = iconChoice ? binaryBlob(iconChoice) : null;
        result = await buildProjectApk(state.project, {
          appName: name, packageName: pkgId, versionName, versionCode,
          webSourcePath, entryFileName, minSdk, targetSdk, iconBlob,
          onStep: (step) => {
            if (resultEl) resultEl.innerHTML = `<div class="hint-box" style="margin-top:12px">${icon('sync')}<span>${esc(step.label)}${step.detail ? ' · ' + esc(step.detail) : ''}</span></div>`;
          },
        });

        // keep the APK inside the project, like an Android Studio build/ folder
        const buildPath = `build/${result.filename}`;
        const b64 = await blobToBase64(result.blob);
        const bins = { ...binariesOf(state.project) };
        for (const key of Object.keys(bins)) if (key.startsWith('build/') && key !== buildPath) delete bins[key];
        bins[buildPath] = { mime: 'application/vnd.android.package-archive', size: result.totalBytes, b64 };
        state.project.binaries = bins;
        state.project.files = writeWebappManifest(state.project.files, {
          appName: name, packageName: pkgId, versionName, versionCode,
          webSourcePath: isWebApp ? (manifest?.webSourcePath || WEBAPP_SOURCE_DIR) : '',
          entryFileName, projectType: 'APK', iconPath: iconChoice || '',
        });
        state.project.appType = 'webapp';
        state.project.appName = name;
        state.project.packageName = pkgId;
        state.project.versionName = versionName;
        state.project.versionCode = versionCode;
        state.project.webSourcePath = webSourcePath;
        state.project.minSdk = minSdk;
        state.project.targetSdk = targetSdk;
        state.project.iconPath = iconChoice || '';
        await saveProject(state.project);
        renderFileTabs?.();
        renderMobileTree?.();

        const iconLine = result.iconApplied
          ? `图标 ${iconChoice}（已写入 ${result.iconFileCount} 个密度文件）`
          : `图标 WebNeo 默认（${result.iconFileCount ? result.iconFileCount + ' 个文件' : '内置'}）`;
        const sdkLine = `minSdk ${minSdk} · targetSdk ${targetSdk} · ${iconLine}`;
        if (resultEl) {
          resultEl.innerHTML = `<div class="hint-box" style="margin-top:12px;background:color-mix(in srgb, var(--md-sys-color-primary-container) 45%, transparent)">${icon('task_alt')}<span><b>APK 编译完成</b><br><code class="inline-code">${esc(buildPath)}</code> · ${formatBytes(result.totalBytes)}<br><span style="opacity:.85">${esc(sdkLine)}</span><br><span style="opacity:.7">${esc(result.files.slice(0, 12).join(' · '))}${result.files.length > 12 ? ' …' : ''}</span></span></div>`;
        }
        toast('APK 编译完成，已存入 build/', { type: 'success' });
        const installNow = await confirmDialog({
          title: 'APK 已生成，是否安装？',
          message: `${buildPath} · ${formatBytes(result.totalBytes)} · ${pkgId} ${versionName} (${versionCode})。安装需要在系统设置里允许「安装未知应用」。\n若桌面图标还是旧的：先卸载旧版本再装（同包名覆盖安装时，部分桌面会缓存旧图标）。`,
          confirmText: '安装',
          cancelText: '稍后',
        });
        if (installNow) await installApkBlob(result.blob, result.filename);
        return;
      }
      result = await buildWebAppZip(flattenWebappProject(state.project), {
        name,
        shortName: content.querySelector('#pkgShort').value.trim() || name,
        description: content.querySelector('#pkgDesc').value.trim(),
        themeColor: content.querySelector('#pkgColor').value || DEFAULT_SEED,
      });
      downloadWebApp(result);
      resultEl.innerHTML = `<div class="hint-box" style="margin-top:12px;background:color-mix(in srgb, var(--md-sys-color-primary-container) 45%, transparent)">${icon('task_alt')}<span><b>PWA 打包完成并已开始下载</b><br>${esc(result.filename)} · ${formatBytes(result.totalBytes)}<br><span style="opacity:.85">解压后部署到任意 HTTPS 静态服务器，即可「添加到主屏幕」离线运行。</span></span></div>`;
      toast('PWA 打包完成', { type: 'success' });
    } catch (err) {
      console.error(err);
      const msg = err.message || String(err);
      const host = content.querySelector('#pkgResult');
      if (host) host.innerHTML = `<div class="hint-box" style="margin-top:12px;background:color-mix(in srgb, #d93025 12%, transparent)">${icon('error')}<span><b>打包失败</b><br>${esc(msg)}</span></div>`;
      toast('打包失败：' + msg, { type: 'error' });
    } finally {
      btn.disabled = false;
      btn.innerHTML = orig;
      delete btn.dataset.busy;
    }
  }

  openSheet({
    title: '编译与打包',
    subtitle: 'Android APK（build/）· PWA WebApp ZIP',
    content,
    onClose: () => { if (iconObjectUrl) URL.revokeObjectURL(iconObjectUrl); },
    actions: [
      { label: '编译为 APK', icon: 'android', variant: 'filled', keepOpen: true, onClick: async (handle, e) => { await runPackage('apk', e.currentTarget); return false; } },
      { label: '打包 PWA ZIP', icon: 'deployed_code', variant: 'tonal', keepOpen: true, onClick: async (handle, e) => { await runPackage('pwa', e.currentTarget); return false; } },
    ],
  });
}
/* ==========================================================================
   关于页（standalone）
   ========================================================================== */

const QQ_GROUP = '1082060575';
const BILI_UID = '1352017929';
const QQ_GROUP_SCHEME = `mqqapi://card/show_pslcard?src_type=internal&version=1&uin=${QQ_GROUP}&card_type=group&source=qrcode`;

function openAboutPage() {
  const page = $('aboutPage');
  if (!page) return;
  const ver = window.__webneoVersion || 'Beta2';
  const verEl = $('aboutVersion');
  if (verEl) verEl.textContent = `版本 ${ver}`;
  page.classList.add('open');
  page.setAttribute('aria-hidden', 'false');
  const scroller = page.querySelector('.about-scroll');
  if (scroller) scroller.scrollTop = 0;
}

function closeAboutPage() {
  const page = $('aboutPage');
  if (!page) return;
  page.classList.remove('open');
  page.setAttribute('aria-hidden', 'true');
}

/** Jump straight into the QQ group card (native intent in the Android shell, copy fallback elsewhere). */
function joinQQGroup() {
  const bridge = window.WebNeoAndroid;
  if (bridge && typeof bridge.openIntent === 'function') {
    let opened = false;
    try { opened = bridge.openIntent(QQ_GROUP_SCHEME) !== false; } catch { opened = false; }
    if (opened) { toast('正在打开 QQ…', { duration: 1600 }); return; }
  }
  // Plain browser: hand the number over so the user can join in two taps.
  copyText(QQ_GROUP)
    .then(() => toast(`群号 ${QQ_GROUP} 已复制，去 QQ 搜索加入`, { type: 'success', duration: 3200 }))
    .catch(() => toast(`QQ 群：${QQ_GROUP}`, { duration: 3600 }));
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
  back?.addEventListener('click', closeAboutPage);
  $('aboutQQ')?.addEventListener('click', joinQQGroup);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && page.classList.contains('open')) closeAboutPage();
  });
}

function exportSingleHtml() {
  if (!state.project) return;
  const html = buildStandaloneHtml(state.project);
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
    { id: 'core.preview', title: '运行并查看预览', icon: 'play_arrow', run: () => navigate('preview') },
    { id: 'core.visual', title: '打开可视化编辑', icon: 'design_services', run: () => navigate('visual') },
    { id: 'core.problems', title: '查看问题清单', icon: 'bug_report', run: () => openProblemsSheet() },
    { id: 'core.plugins', title: '管理插件', icon: 'extension', run: () => navigate('plugins') },
    { id: 'core.ai', title: '打开 AI 助手', icon: 'wand_stars', run: () => ai.show() },
    { id: 'core.newfile', title: '新建文件…', icon: 'note_add', run: async () => { const p = await promptNewFileName(); if (p) createFile(p.trim(), defaultContentForExt(p)); } },
    { id: 'core.format', title: '格式化当前文件', icon: 'format_align_left', run: () => doFormat() },
    { id: 'core.theme', title: '切换深色 / 浅色主题', icon: isDarkMode(state.settings.themeMode) ? 'light_mode' : 'dark_mode', run: () => {
      state.settings.themeMode = isDarkMode(state.settings.themeMode) ? 'light' : 'dark';
      saveSettings(state.settings); applyThemeNow(); toast(state.settings.themeMode === 'dark' ? '已切换到深色主题' : '已切换到浅色主题');
    } },
    { id: 'core.package', title: '打包项目（APK / PWA）…', icon: 'deployed_code', run: () => openPackageSheet() },
    { id: 'core.export-json', title: '导出项目 JSON', icon: 'download', run: () => { if (!state.project) return; download(`${safeFileName(state.project.name)}.webneo.json`, exportProjectJson(state.project), 'application/json'); toast('已导出项目 JSON', { type: 'success' }); } },
    { id: 'core.export-html', title: '导出单文件 HTML', icon: 'ios_share', run: () => exportSingleHtml() },
    { id: 'core.settings', title: '打开设置', icon: 'settings', run: () => openSettingsSheet() },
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

function openSettingsSheet(section) {
  const s = state.settings;
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="set-group" id="setAppearance">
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
    </div>

    <div class="set-group" id="setEditor">
      <div class="set-group-title">编辑器</div>
      <div class="set-row">
        <div class="set-text"><div class="set-label">字体大小</div><div class="set-desc"><span id="setFontVal">${s.fontSize}</span> px · 本地 Monaco</div></div>
        <div class="set-control" style="width:150px"><input type="range" min="12" max="20" step="1" value="${s.fontSize}" id="setFontSize" style="width:100%;accent-color:var(--md-sys-color-primary)"></div>
      </div>
      <div class="set-row"><div class="set-text"><div class="set-label">自动换行</div><div class="set-desc">长代码行在编辑器内折行显示</div></div><div class="set-control"><md-switch id="setWordWrap" ${s.wordWrap ? 'selected' : ''}></md-switch></div></div>
      <div class="set-row"><div class="set-text"><div class="set-label">Tab 宽度</div><div class="set-desc">缩进使用的空格数</div></div><div class="set-control"><div class="mini-seg" id="setTabSize"><button class="mini-opt ${s.tabSize === 2 ? 'active' : ''}" data-v="2">2 空格</button><button class="mini-opt ${s.tabSize === 4 ? 'active' : ''}" data-v="4">4 空格</button></div></div></div>
      <div class="set-row"><div class="set-text"><div class="set-label">自动保存</div><div class="set-desc">编辑后自动写入本机数据库</div></div><div class="set-control"><md-switch id="setAutoSave" ${s.autoSave ? 'selected' : ''}></md-switch></div></div>
      <div class="set-row"><div class="set-text"><div class="set-label">自动刷新预览</div><div class="set-desc">保存后自动重建预览窗口</div></div><div class="set-control"><md-switch id="setAutoRefresh" ${s.autoRefresh ? 'selected' : ''}></md-switch></div></div>
    </div>

    <div class="set-group" id="setAI">
      <div class="set-group-title">AI 助手</div>
      <div class="set-row" style="flex-direction:column;align-items:stretch;gap:8px">
        <div class="set-text"><div class="set-label">服务商</div><div class="set-desc">支持任何 OpenAI 兼容的 Chat Completions 接口</div></div>
        <div class="provider-row" id="setProvider">${AI_PROVIDERS.map((p) => `<button class="mini-opt ${s.ai.provider === p.id ? 'active' : ''}" data-provider="${p.id}" style="height:34px">${p.name}</button>`).join('')}</div>
      </div>
      <div class="set-stack">
        <div class="set-field"><label>Base URL</label><input class="inp" id="setBaseUrl" value="${esc(s.ai.baseUrl)}" placeholder="https://api.deepseek.com/v1" spellcheck="false" autocomplete="off" autocapitalize="off"></div>
        <div class="set-field"><label>API Key <span style="font-weight:400">（仅保存在此浏览器的 localStorage 中）</span></label><input class="inp" id="setApiKey" type="password" value="${esc(s.ai.apiKey)}" placeholder="sk-…" spellcheck="false" autocomplete="off" autocapitalize="off"></div>
        <div class="set-field"><label>模型名称</label><input class="inp" id="setModel" value="${esc(s.ai.model)}" placeholder="deepseek-chat" spellcheck="false" autocomplete="off" autocapitalize="off"></div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <button class="btn btn-tonal btn-sm" id="setTestAI">${icon('bolt')}测试连接</button>
          <span id="setTestResult" style="font-size:12.5px;color:var(--md-sys-color-on-surface-variant)"></span>
        </div>
        <div class="hint-box">${icon('info')}<span>Agent 模式开启后，AI 会通过工具调用直接读取和修改当前项目文件，并自动保存与刷新预览；关闭后只输出代码建议，由你点击「应用」。</span></div>
      </div>
    </div>

    <div class="set-group" id="setData">
      <div class="set-group-title">数据</div>
      <div class="set-row"><div class="set-text"><div class="set-label">导出全部数据</div><div class="set-desc">项目、插件与设置打包为一个 JSON 备份</div></div><div class="set-control"><button class="btn btn-outlined btn-sm" id="setExportAll">${icon('download')}导出</button></div></div>
      <div class="set-row"><div class="set-text"><div class="set-label" style="color:var(--md-sys-color-error)">清空全部数据</div><div class="set-desc">删除所有项目、插件与设置，恢复初始状态</div></div><div class="set-control"><button class="btn btn-text btn-sm" id="setWipe" style="color:var(--md-sys-color-error)">${icon('delete')}清空</button></div></div>
    </div>

    <div class="set-group" id="setAbout">
      <div class="set-group-title">关于</div>
      <div class="about-card">
        <div class="about-logo"><img src="icons/icon-192.png" alt="WebNeo" draggable="false"></div>
        <div class="about-name">WebNeo</div>
        <div class="about-ver">版本 Beta2 · 移动端网页开发 WebApp</div>
        <button class="btn btn-tonal btn-sm" id="setAboutOpen" style="margin-top:12px">${icon('info')}打开关于页</button>
      </div>
    </div>`;

  const sh = openSheet({ title: '设置', subtitle: '外观、编辑器、AI 服务与数据', content: wrap, className: 'sheet-settings' });
  const body = sh.body;

  body.querySelector('#setAboutOpen')?.addEventListener('click', () => {
    sh.close();
    setTimeout(() => openAboutPage(), 200);
  });

  const persist = () => saveSettings(state.settings);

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
  // Editor
  body.querySelector('#setFontSize').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    state.settings.fontSize = v;
    body.querySelector('#setFontVal').textContent = String(v);
    persist(); editor?.setOptions({ fontSize: v }); persistProject();
  });
  body.querySelector('#setWordWrap').addEventListener('change', (e) => {
    state.settings.wordWrap = e.target.selected;
    persist(); editor?.setOptions({ wordWrap: state.settings.wordWrap }); persistProject();
  });
  body.querySelectorAll('#setTabSize .mini-opt').forEach((b) => b.addEventListener('click', () => {
    body.querySelectorAll('#setTabSize .mini-opt').forEach((x) => x.classList.toggle('active', x === b));
    state.settings.tabSize = Number(b.dataset.v);
    persist(); editor?.setOptions({ tabSize: state.settings.tabSize }); persistProject();
  }));
  body.querySelector('#setAutoSave').addEventListener('change', (e) => {
    state.settings.autoSave = e.target.selected;
    persist(); updateSavedStatus();
  });
  body.querySelector('#setAutoRefresh').addEventListener('change', (e) => {
    state.settings.autoRefresh = e.target.selected;
    persist();
  });

  // AI
  const readAiInputs = () => {
    state.settings.ai.baseUrl = body.querySelector('#setBaseUrl').value.trim();
    state.settings.ai.apiKey = body.querySelector('#setApiKey').value.trim();
    state.settings.ai.model = body.querySelector('#setModel').value.trim();
    persist();
    ai.updateHeader();
  };
  body.querySelectorAll('#setProvider [data-provider]').forEach((b) => b.addEventListener('click', () => {
    const p = AI_PROVIDERS.find((x) => x.id === b.dataset.provider);
    if (!p) return;
    body.querySelectorAll('#setProvider [data-provider]').forEach((x) => x.classList.toggle('active', x === b));
    state.settings.ai.provider = p.id;
    if (p.id !== 'custom') {
      body.querySelector('#setBaseUrl').value = p.baseUrl;
      body.querySelector('#setModel').value = p.model;
    }
    readAiInputs();
  }));
  ['#setBaseUrl', '#setApiKey', '#setModel'].forEach((sel) => {
    body.querySelector(sel).addEventListener('change', () => {
      state.settings.ai.provider = 'custom';
      body.querySelectorAll('#setProvider [data-provider]').forEach((x) => x.classList.toggle('active', x.dataset.provider === 'custom'));
      readAiInputs();
    });
  });
  body.querySelector('#setTestAI').addEventListener('click', async () => {
    readAiInputs();
    const resEl = body.querySelector('#setTestResult');
    const cfg = state.settings.ai;
    if (!cfg.apiKey) { resEl.textContent = '请先填写 API Key'; resEl.style.color = 'var(--md-sys-color-error)'; return; }
    resEl.textContent = '正在连接…'; resEl.style.color = 'var(--md-sys-color-on-surface-variant)';
    const t0 = performance.now();
    try {
      const r = await chatCompletion({
        baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model,
        messages: [{ role: 'user', content: '回复两个字：你好' }],
        tools: null, temperature: 0,
      });
      resEl.textContent = `连接成功 · ${Math.round(performance.now() - t0)}ms · 回复：${(r.content || '').trim().slice(0, 20) || '（空）'}`;
      resEl.style.color = '#34d399';
    } catch (e) {
      resEl.textContent = e.message || '连接失败';
      resEl.style.color = 'var(--md-sys-color-error)';
    }
  });

  // Data
  body.querySelector('#setExportAll').addEventListener('click', async () => {
    const data = await exportAllData();
    download(`webneo-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2), 'application/json');
    toast('已导出全部数据', { type: 'success' });
  });
  body.querySelector('#setWipe').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: '清空全部数据？', message: '所有项目、插件与设置都会被删除，且无法恢复。建议先导出备份。', confirmText: '清空并重启', danger: true });
    if (!ok) return;
    try { indexedDB.deleteDatabase('webneo-db'); } catch { /* */ }
    try { localStorage.clear(); } catch { /* */ }
    location.reload();
  });

  if (section === 'ai') setTimeout(() => body.querySelector('#setAI')?.scrollIntoView({ block: 'start' }), 350);
  if (section === 'about') setTimeout(() => body.querySelector('#setAbout')?.scrollIntoView({ block: 'start' }), 350);
}

/* ==========================================================================
   Misc sheets: about / menu / template etc.
   ========================================================================== */

function openMainMenu() {
  const p = state.project;
  const items = [];
  if (p && isWebAppProject(p)) {
    items.push({ icon: 'android', label: '编译为 APK', desc: '输出到工程 build/ 目录，可直接安装', onClick: () => openPackageSheet() });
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
  items.push({ icon: 'settings', label: '设置', onClick: () => openSettingsSheet() });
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

const PROJECT_SORT_LABELS = { recent: '最近修改', name: '名称', size: '大小' };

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
    html += `<button type="button" class="mt-row mt-file ${active ? 'active' : ''} ${isBin ? 'mt-bin' : ''}" data-tree-file="${esc(f.path)}"${isBin ? ' data-tree-bin="1"' : ''} title="${isBin ? '点击查看操作，长按删除' : '长按重命名或删除'}">
      ${icon(isBin ? binaryIconName(f.path) : (kind === 'html' ? 'code' : fileIconName(f.path)), 'mt-ficon k-' + kind)}
      <span class="mt-name">${esc(f.name)}</span>
      ${active && state.dirty ? '<i class="mt-dirty" aria-label="未保存"></i>' : ''}
    </button>`;
  }
  return html;
}

function renderMobileTree() {
  const host = $('mTree');
  if (!host) return;
  if (!state.project) { host.innerHTML = ''; return; }
  const root = buildFileTree(treeFilesOf(state.project), dirsOf(state.project));
  host.innerHTML = `
    <button type="button" class="mt-row mt-root" data-root="1" aria-expanded="${!state.rootCollapsed}">
      ${icon(state.rootCollapsed ? 'chevron_right' : 'expand_more', 'mt-chev')}
      ${icon(state.rootCollapsed ? 'folder' : 'folder_open', 'mt-folder mt-folder-root')}
      <span class="mt-name">${esc(state.project.name)}</span>
    </button>
    ${state.rootCollapsed ? '' : `<div class="mt-children mt-root-children">${treeHtml(root)}</div>`}`;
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
      closeMobileDrawer();
      openBinarySheet(path);
      return;
    }
    setActiveFile(path);
    closeMobileDrawer();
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
  actionSheet(path, [
    { icon: 'edit', label: '重命名', desc: '修改文件名或移动到其他目录', onClick: () => renameFilePrompt(path) },
    { icon: 'delete', label: '删除文件', desc: '从项目中移除该文件', danger: true, onClick: () => deleteFileWithConfirm(path) },
    { icon: 'content_copy', label: '复制文件路径', onClick: () => copyText(path).then(() => toast('已复制路径', { duration: 1200 })).catch(() => {}) },
  ]);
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
    persistProject.cancel?.();
    if (p && state.dirty) { await saveProject(p); state.dirty = false; }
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
  ai?.setHistory([]);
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
  const isApp = isWebAppProject(state.project);
  // WebApp 项目：第 1 项是编译；纯 Web 项目不提供编译，AI 助手顶到第 1 项
  if (isApp) items.push({ icon: 'android', label: '编译为 APK', desc: '输出到工程 build/ 目录，可直接安装', onClick: () => openPackageSheet() });
  items.push({ icon: 'wand_stars', label: 'AI 助手', desc: '让 AI 读写 WebNeo 里任意项目', onClick: () => ai.toggle() });
  items.push({ icon: 'format_align_left', label: '格式化文件', desc: '整理当前文件的缩进与换行', onClick: () => doFormat() });
  const prob = state.project ? lspProblems(state.project) : { errors: 0, warnings: 0 };
  items.push({ icon: 'bug_report', label: '问题', desc: `${prob.errors} 个错误 · ${prob.warnings} 个警告（HTML/CSS/JS 本地语言服务）`, onClick: () => openProblemsSheet() });
  items.push({ icon: 'search', label: '查找', onClick: () => { editor?.find(); } });
  items.push({ icon: 'design_services', label: '可视化编辑', desc: '点选预览元素改样式', onClick: () => navigate('visual') });
  items.push({ icon: 'note_add', label: '新建文件', onClick: async () => {
    const path = await promptNewFileName();
    if (path) { createFile(path.trim(), defaultContentForExt(path)); renderMobileTree(); }
  } });
  for (const t of pluginHost.getToolbars()) {
    items.push({ icon: t.icon || 'extension', label: t.label || t.title, onClick: () => {
      try { t?.run(); } catch (e) { toast('插件命令出错：' + e.message, { type: 'error' }); }
    } });
  }
  items.push({ icon: 'extension', label: '插件管理', onClick: () => navigate('plugins') });
  items.push({ icon: 'folder_open', label: '项目操作', onClick: () => state.project && openProjectMenu(state.project.id) });
  items.push({ icon: 'settings', label: '设置', onClick: () => openSettingsSheet() });
  actionSheet('更多操作', items);
}

function toggleProjectSearch(force) {
  const bar = $('mSearchBar');
  if (!bar) return;
  const show = typeof force === 'boolean' ? force : bar.hidden;
  bar.hidden = !show;
  if (show) {
    setTimeout(() => $('mSearchInput')?.focus(), 30);
  } else {
    state.projectQuery = '';
    const inp = $('mSearchInput');
    if (inp) inp.value = '';
    renderProjects();
  }
}

function cycleProjectSort() {
  const order = ['recent', 'name', 'size'];
  const next = order[(order.indexOf(state.projectSort || 'recent') + 1) % order.length];
  state.projectSort = next;
  renderProjects();
  toast('项目排序：' + PROJECT_SORT_LABELS[next], { duration: 1200 });
}

/* ==========================================================================
   Statics: icons, quick actions, events
   ========================================================================== */

function decorateStaticIcons() {
  $('btnMenu').innerHTML = icon('menu');
  $('btnPalette').innerHTML = icon('search');
  $('btnPackage').innerHTML = icon('deployed_code');
  $('btnPackage').title = '打包项目（APK / PWA）';
  $('btnSettings').innerHTML = icon('settings');
  $('fabAI').innerHTML = icon('wand_stars');
  $('btnNewProject').innerHTML = `${icon('add')}<span>新建项目</span>`;
  $('btnImportProject').innerHTML = `${icon('upload')}<span>导入</span>`;
  $('splitRefresh').innerHTML = icon('refresh');
  $('btnPreviewMenu').innerHTML = icon('more_vert');
  $('btnClearConsole').innerHTML = icon('cleaning_services');
  $('btnCloseConsole').innerHTML = icon('expand_more');
  $('btnVisualUndo').innerHTML = icon('undo');
  $('btnVisualRedo').innerHTML = icon('redo');
  $('btnVisualReload').innerHTML = icon('refresh');
  $('btnPluginDocs').innerHTML = `${icon('school')}<span>开发文档</span>`;
  $('btnPluginNew').innerHTML = `${icon('edit_note')}<span>编写插件</span>`;
  $('btnPluginInstall').innerHTML = `${icon('upload')}<span>从 .js 文件安装插件</span>`;
  $('editorEmptyIcon').innerHTML = icon('description');
  // v1.2 mobile IDE toolbar + drawer icons
  const mobileIcons = {
    mMenu: 'menu', mSearch: 'search', mSort: 'sort', mSettings: 'settings',
    hdPluginsIc: 'extension', hdDocsIc: 'school', hdImportZipIc: 'folder_special', hdAboutIc: 'info',
    cpClose: 'arrow_back', createCube: 'deployed_code',
    cpTypeWebIc: 'language', cpTypeAppIc: 'android',
    mDrawerBtn: 'menu', mUndo: 'undo', mRedo: 'redo', mRun: 'play_arrow', mSave: 'save', mMore: 'more_vert',
    mBackPreview: 'arrow_back', mPrevMenu: 'more_vert',
    mBackVisual: 'arrow_back', mVisAI: 'wand_stars',
    mBackPlugins: 'arrow_back', mPluginDocs: 'school', mPluginNew: 'edit_note',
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
  $('btnPackage').addEventListener('click', openPackageSheet);
  $('btnSettings').addEventListener('click', () => openSettingsSheet());
  $('fabAI').addEventListener('click', () => ai.toggle());

  // Mobile IDE toolbar (v1.2)
  $('mMenu')?.addEventListener('click', openHomeDrawer);
  $('mSearch')?.addEventListener('click', () => toggleProjectSearch());
  $('mSort')?.addEventListener('click', cycleProjectSort);
  $('mSettings')?.addEventListener('click', () => openSettingsSheet());
  $('mDrawerBtn')?.addEventListener('click', openMobileDrawer);
  $('mUndo')?.addEventListener('click', () => editor?.undo());
  $('mRedo')?.addEventListener('click', () => editor?.redo());
  $('mRun')?.addEventListener('click', () => openPreviewWithConsole(false));
  $('mSave')?.addEventListener('click', () => saveNow(true));
  $('mMore')?.addEventListener('click', openCodeMoreSheet);
  $('lspChip')?.addEventListener('click', openProblemsSheet);
  $('mBackPreview')?.addEventListener('click', () => navigate('code'));
  $('mBackVisual')?.addEventListener('click', () => navigate('code'));
  $('mBackPlugins')?.addEventListener('click', () => navigate('projects'));
  $('mPrevMenu')?.addEventListener('click', openPreviewMenu);
  $('btnPreviewMenu')?.addEventListener('click', openPreviewMenu);
  $('mVisAI')?.addEventListener('click', () => ai.toggle());
  $('mPluginDocs')?.addEventListener('click', openPluginDocs);
  $('mPluginNew')?.addEventListener('click', () => openPluginEditor(pluginHost, () => { renderPlugins(); renderCodeToolbar(); }));
  $('mFabNew')?.addEventListener('click', openTemplateSheet);
  $('mSearchInput')?.addEventListener('input', (e) => { state.projectQuery = e.target.value; renderProjects(); });
  $('mSearchClear')?.addEventListener('click', () => {
    const inp = $('mSearchInput');
    if (inp) { inp.value = ''; inp.focus(); }
    state.projectQuery = '';
    renderProjects();
  });
  // Drawer
  $('mDrawerScrim')?.addEventListener('click', closeMobileDrawer);

  // Home side drawer (v1.4)
  $('mHomeScrim')?.addEventListener('click', closeHomeDrawer);
  $('hdPlugins')?.addEventListener('click', () => { closeHomeDrawer(); navigate('plugins'); });
  $('hdDocs')?.addEventListener('click', () => { closeHomeDrawer(); openPluginDocs(); });
  $('hdImportZip')?.addEventListener('click', () => { closeHomeDrawer(); $('importZipFile')?.click(); });
  $('hdAbout')?.addEventListener('click', () => { closeHomeDrawer(); setTimeout(() => openAboutPage(), 180); });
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
    createState.type = b.dataset.type === 'webapp' ? 'webapp' : 'web';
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
    const name = $('cpName').value.trim();
    const app = $('cpAppName');
    if (app.dataset.touched !== '1') app.value = name;
    if ($('cpPkg').dataset.touched !== '1') $('cpPkg').value = slugifyPackage(name);
  });
  $('cpAppName')?.addEventListener('input', () => { $('cpAppName').dataset.touched = '1'; });
  $('cpPkg')?.addEventListener('input', () => { $('cpPkg').dataset.touched = '1'; });
  $('cpName')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitCreatePage(); } });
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
  document.querySelectorAll('#quickKeys button').forEach((b) => b.addEventListener('click', (ev) => {
    ev.preventDefault();
    if (!editorReady || !editor) { toast('编辑器尚未就绪，请稍候'); return; }
    const k = b.dataset.k;
    editor.insertText(k === 'Tab' ? '  ' : k);
  }));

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
    const path = `icon/icon.${ext}`;
    await putBinary(path, file);
    state.project.iconPath = path;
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

  // Preview view（控制台 / 刷新 / 清除缓存 / 多端适配 都收进「预览菜单」）
  $('splitRefresh').addEventListener('click', () => { refreshSplitPreview(); toast('分屏预览已刷新', { duration: 1200 }); });
  $('btnCloseConsole').addEventListener('click', () => togglePreviewConsole(false));
  $('btnClearConsole').addEventListener('click', () => { consoleLogs = []; renderConsole(); toast('控制台已清空', { duration: 1100 }); });

  // Plugins
  $('btnPluginDocs').addEventListener('click', openPluginDocs);
  $('btnPluginNew').addEventListener('click', () => openPluginEditor(pluginHost, () => { renderPlugins(); renderCodeToolbar(); }));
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

  // Global resize
  window.addEventListener('resize', debounce(() => {
    if (state.view === 'preview') fitPreview();
    if (isFitOpen()) layoutFitDevice();
    if (state.view === 'visual') visual?._fit();
    const active = isSplitActive();
    $('codeBody')?.classList.toggle('split', active);
    if (active) { refreshSplitPreview(); editor?.layout(); }
    if (state.view === 'code') renderCodeToolbar();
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
   Boot
   ========================================================================== */

async function boot() {
  initAboutPage();
  applyThemeNow();
  decorateStaticIcons();
  renderQuickActions();

  // Preview hosts
  previewHost = new PreviewHost($('previewFrame'), {
    name: 'preview',
    onConsole: (level, text) => addConsoleLine(level, text),
    onReady: () => addConsoleLine('sys', `预览已更新 · ${state.project?.entry || 'index.html'}`, { sys: true }),
  });
  splitHost = new PreviewHost($('splitFrame'), { name: 'split' });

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
    sheet: $('aiSheet'), backdrop: $('aiBackdrop'), messages: $('aiMessages'), quick: $('aiQuick'),
    input: $('aiInput'), sendBtn: $('aiSend'), closeBtn: $('aiCloseBtn'), settingsBtn: $('aiSettingsBtn'),
    agentToggle: $('aiAgentToggle'), modelLabel: $('aiModelLabel'), avatar: $('aiAvatar'),
  }, {
    getSettings: () => state.settings,
    saveSettings: () => saveSettings(state.settings),
    getProject: () => state.project,
    getProjects: () => state.projects,
    getActiveFile: () => state.activeFile,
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
    openAiSettings: () => openSettingsSheet('ai'),
    getPluginAiTools: () => pluginHost.getAiTools(),
    getPluginQuickActions: () => pluginHost.getAiQuickActions(),
  });
  ai.init();
  window.__webneoAI = ai;

  bindEvents();

  // Load plugins + projects in parallel
  try { await pluginHost.init(); } catch (e) { console.warn('plugin init failed', e); }
  await loadProjects();
  navigate('projects');
  renderFileTabs();
  renderCodeToolbar();
  renderMobileBar();
  initFitModal();
  updateSavedStatus();
  ai.setHistory(state.project?.aiHistory || []);
  updateConsoleBadge();

  // Initial Monaco load (finishes in background)
  const editorPromise = ensureEditor().catch(() => {});
  const timeout = new Promise((r) => setTimeout(r, 1400));
  await Promise.race([editorPromise, timeout]);
  $('boot')?.classList.add('done');
  setTimeout(() => $('boot')?.remove(), 700);

  // Service worker for offline PWA (only meaningful over http/https, not inside a sandboxed preview)
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol) && window.self === window.top) {
    const registerSW = () => navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW registration skipped:', e.message));
    if (document.readyState === 'complete') registerSW(); else window.addEventListener('load', registerSW);
  }
}

/* ==========================================================================
   Native shell integration (Android WebView / hardware back button)
   ========================================================================== */
window.__webneoBack = function () {
  try {
    if (ai && ai.open) { ai.hide(); return true; }
    if (isFitOpen()) { closeFitModal(); return true; }
    const openSheetEl = document.querySelector('#sheetLayer .sheet-wrap.open');
    if (openSheetEl) {
      const btn = openSheetEl.querySelector('.sheet-close') || openSheetEl.querySelector('.sheet-backdrop');
      if (btn) { btn.click(); return true; }
    }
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
window.__webneoVersion = 'Beta2';
if (window.WebNeoAndroid && window.WebNeoAndroid.getPlatform) document.documentElement.dataset.platform = 'android';

boot().catch((e) => {
  console.error('[WebNeo] boot failed:', e);
  const tip = $('bootTip');
  if (tip) tip.textContent = '启动失败：' + (e?.message || e);
});