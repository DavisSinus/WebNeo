// WebNeo · starter templates, UI snippets (used by plugins & visual components)
import { PHP_TEMPLATES } from './templates-php.js';

/* ------------------------------------------------------------------ */
/* 1. Aurora landing page                                              */
/* ------------------------------------------------------------------ */
const todoHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Flow 待办清单</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="app">
    <header class="app-head">
      <div>
        <p class="date" id="date">今天</p>
        <h1>我的待办</h1>
      </div>
      <div class="progress-ring" id="progressRing">
        <span id="progressText">0%</span>
      </div>
    </header>

    <form class="add-form" id="addForm">
      <input id="todoInput" type="text" placeholder="添加一个新任务…" maxlength="80" autocomplete="off">
      <button type="submit" aria-label="添加">＋</button>
    </form>

    <div class="filters" id="filters">
      <button class="filter active" data-filter="all">全部</button>
      <button class="filter" data-filter="active">进行中</button>
      <button class="filter" data-filter="done">已完成</button>
    </div>

    <ul class="todo-list" id="todoList"></ul>

    <div class="empty" id="empty">
      <div class="empty-icon">🌿</div>
      <p id="emptyText">还没有任务，添加第一件想做的事吧</p>
    </div>

    <footer class="app-foot">
      <span id="summary">共 0 项</span>
      <button class="clear-btn" id="clearDone">清除已完成</button>
    </footer>
  </main>
  <script src="app.js"></script>
</body>
</html>
`;

const todoCss = `:root {
  --bg: #f4f1fb;
  --card: #ffffff;
  --ink: #1d1a2b;
  --muted: #7a7690;
  --accent: #6750d8;
  --accent-soft: #ece7ff;
  --done: #12a37c;
  --line: rgba(29, 26, 43, 0.08);
}

* { box-sizing: border-box; }

body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  justify-content: center;
  padding: 28px 16px 48px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
  color: var(--ink);
  background:
    radial-gradient(600px 300px at 90% -10%, rgba(103, 80, 216, 0.18), transparent),
    radial-gradient(500px 260px at 0% 20%, rgba(18, 163, 124, 0.12), transparent),
    var(--bg);
}

.app {
  width: 100%;
  max-width: 480px;
  background: var(--card);
  border-radius: 28px;
  padding: 26px 22px 18px;
  box-shadow: 0 24px 60px rgba(29, 26, 43, 0.14);
}

.app-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20px;
}

.date { margin: 0 0 2px; font-size: 13px; color: var(--accent); font-weight: 700; }
.app-head h1 { margin: 0; font-size: 28px; letter-spacing: -0.02em; }

.progress-ring {
  width: 58px; height: 58px;
  border-radius: 50%;
  display: grid; place-items: center;
  background: conic-gradient(var(--accent) 0deg, var(--accent-soft) 0deg);
  position: relative;
  font-size: 13px;
  font-weight: 800;
}

.progress-ring::before {
  content: "";
  position: absolute;
  inset: 6px;
  border-radius: 50%;
  background: var(--card);
}

.progress-ring span { position: relative; }

.add-form {
  display: flex;
  gap: 10px;
  margin-bottom: 16px;
}

.add-form input {
  flex: 1;
  min-width: 0;
  padding: 14px 16px;
  font-size: 16px;
  border: 1.5px solid var(--line);
  border-radius: 16px;
  background: #faf9ff;
  color: var(--ink);
  outline: none;
  transition: border-color 0.2s, box-shadow 0.2s;
}

.add-form input:focus { border-color: var(--accent); box-shadow: 0 0 0 4px var(--accent-soft); }

.add-form button {
  width: 52px;
  border: 0;
  border-radius: 16px;
  font-size: 26px;
  line-height: 1;
  color: #fff;
  background: var(--accent);
  cursor: pointer;
  transition: transform 0.15s;
}

.add-form button:active { transform: scale(0.94); }

.filters { display: flex; gap: 8px; margin-bottom: 12px; }

.filter {
  padding: 7px 15px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

.filter.active { background: var(--accent-soft); color: var(--accent); }

.todo-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }

.todo-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 14px;
  border-radius: 16px;
  background: #faf9ff;
  border: 1px solid var(--line);
  animation: pop 0.22s ease;
}

@keyframes pop { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }

.todo-check {
  width: 24px; height: 24px;
  flex: none;
  border-radius: 50%;
  border: 2px solid #cfcae6;
  background: transparent;
  cursor: pointer;
  display: grid; place-items: center;
  color: transparent;
  font-size: 13px;
}

.todo-item.done .todo-check { background: var(--done); border-color: var(--done); color: #fff; }
.todo-item.done .todo-text { color: var(--muted); text-decoration: line-through; }

.todo-text { flex: 1; font-size: 15px; word-break: break-word; }

.todo-del {
  border: 0;
  background: transparent;
  color: #b9b5cc;
  font-size: 18px;
  cursor: pointer;
  padding: 4px 6px;
  border-radius: 8px;
}

.todo-del:hover { color: #e5484d; background: rgba(229, 72, 77, 0.08); }

.empty { padding: 38px 10px 30px; text-align: center; color: var(--muted); font-size: 14px; }
.empty-icon { font-size: 34px; margin-bottom: 8px; }
.empty[hidden] { display: none; }

.app-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
  color: var(--muted);
  font-size: 13px;
}

.clear-btn { border: 0; background: transparent; color: var(--accent); font-weight: 600; cursor: pointer; font-size: 13px; }
.clear-btn:disabled { opacity: 0.4; cursor: default; }
`;

const todoJs = `// Flow 待办清单
(function () {
  var STORAGE_KEY = 'flow-todos-v1';
  var todos = load();
  var filter = 'all';

  var listEl = document.getElementById('todoList');
  var emptyEl = document.getElementById('empty');
  var emptyText = document.getElementById('emptyText');
  var summaryEl = document.getElementById('summary');
  var ringEl = document.getElementById('progressRing');
  var progressText = document.getElementById('progressText');
  var form = document.getElementById('addForm');
  var input = document.getElementById('todoInput');
  var clearDone = document.getElementById('clearDone');
  var dateEl = document.getElementById('date');

  function load() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || []; }
    catch (e) { return []; }
  }
  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(todos)); } catch (e) {}
  }

  var now = new Date();
  dateEl.textContent = (now.getMonth() + 1) + ' 月 ' + now.getDate() + ' 日 · 星期' + '日一二三四五六'[now.getDay()];

  function render() {
    var visible = todos.filter(function (t) {
      if (filter === 'active') return !t.done;
      if (filter === 'done') return t.done;
      return true;
    });

    listEl.innerHTML = '';
    visible.forEach(function (t) {
      var li = document.createElement('li');
      li.className = 'todo-item' + (t.done ? ' done' : '');

      var check = document.createElement('button');
      check.className = 'todo-check';
      check.textContent = '✓';
      check.setAttribute('aria-label', '切换完成状态');
      check.addEventListener('click', function () { t.done = !t.done; save(); render(); });

      var text = document.createElement('span');
      text.className = 'todo-text';
      text.textContent = t.text;

      var del = document.createElement('button');
      del.className = 'todo-del';
      del.textContent = '✕';
      del.setAttribute('aria-label', '删除');
      del.addEventListener('click', function () {
        todos = todos.filter(function (x) { return x.id !== t.id; });
        save(); render();
      });

      li.append(check, text, del);
      listEl.appendChild(li);
    });

    var done = todos.filter(function (t) { return t.done; }).length;
    var percent = todos.length ? Math.round((done / todos.length) * 100) : 0;
    ringEl.style.background = 'conic-gradient(var(--accent) ' + (percent * 3.6) + 'deg, var(--accent-soft) 0deg)';
    progressText.textContent = percent + '%';
    summaryEl.textContent = '共 ' + todos.length + ' 项 · 已完成 ' + done + ' 项';
    clearDone.disabled = done === 0;

    emptyEl.hidden = visible.length > 0;
    emptyText.textContent = filter === 'done' ? '还没有完成的任务' : filter === 'active' ? '所有任务都完成啦 🎉' : '还没有任务，添加第一件想做的事吧';
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    todos.unshift({ id: Date.now().toString(36), text: text, done: false });
    input.value = '';
    save(); render();
  });

  document.getElementById('filters').addEventListener('click', function (e) {
    var btn = e.target.closest('.filter');
    if (!btn) return;
    filter = btn.dataset.filter;
    document.querySelectorAll('.filter').forEach(function (b) { b.classList.toggle('active', b === btn); });
    render();
  });

  clearDone.addEventListener('click', function () {
    todos = todos.filter(function (t) { return !t.done; });
    save(); render();
  });

  if (!todos.length) {
    todos = [
      { id: 'demo-1', text: '体验 Flow 待办清单', done: true },
      { id: 'demo-2', text: '点击右上角切换到「可视化」试试改样式', done: false },
      { id: 'demo-3', text: '打包成 WebApp 安装到手机', done: false }
    ];
    save();
  }
  render();
})();
`;

/* ------------------------------------------------------------------ */
/* 3. Portfolio                                                        */
/* ------------------------------------------------------------------ */
const blankHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>我的网页</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="wrap">
    <h1>你好，WebNeo</h1>
    <p>从这里开始，写下你的第一个网页。</p>
    <button id="helloBtn">点我一下</button>
  </main>
  <script src="app.js"></script>
</body>
</html>
`;

const blankCss = `* { box-sizing: border-box; }

body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  font-family: -apple-system, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
  background: linear-gradient(160deg, #f5f3ff, #eefbf7);
  color: #1f1c2e;
}

.wrap { text-align: center; padding: 32px 22px; }

h1 { margin: 0 0 10px; font-size: 34px; letter-spacing: -0.02em; }

p { margin: 0 0 22px; color: #6b6880; }

button {
  padding: 12px 26px;
  border: 0;
  border-radius: 999px;
  font-size: 15px;
  font-weight: 700;
  color: #fff;
  background: #6750d8;
  cursor: pointer;
  transition: transform 0.15s;
}

button:active { transform: scale(0.95); }
`;

const blankJs = `// 在这里编写你的 JavaScript
document.getElementById('helloBtn').addEventListener('click', function () {
  this.textContent = '🎉 你好，WebNeo！';
});
`;

const materialYouHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <meta name="theme-color" content="#6750a4">
  <title>Material You · 示例</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <header class="app-bar">
    <button class="icon-btn" id="themeBtn" aria-label="切换明暗">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M12 3a9 9 0 1 0 9 9 9 9 0 0 0-9-9Zm0 16V5a7 7 0 0 1 0 14Z"/></svg>
    </button>
    <h1 class="app-title">Material You</h1>
    <span class="spacer"></span>
    <button class="icon-btn" id="moreBtn" aria-label="更多">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm0 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm0 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"/></svg>
    </button>
  </header>

  <main class="page">
    <section class="hero">
      <p class="eyebrow">Material Design 3</p>
      <h2 class="display">从一个种子色开始</h2>
      <p class="body-large">这套页面按谷歌 M3 规范写好了颜色角色、字号阶梯、形状与海拔。把 <code>--seed</code> 换成你的品牌色，整套配色会自动跟着变。</p>
      <div class="row">
        <button class="btn filled" id="ctaBtn">开始体验</button>
        <button class="btn tonal">了解更多</button>
      </div>
    </section>

    <h3 class="section-title">组件</h3>
    <div class="chips">
      <button class="chip on">全部</button>
      <button class="chip">设计</button>
      <button class="chip">开发</button>
      <button class="chip">灵感</button>
    </div>

    <div class="cards">
      <article class="card elevated">
        <h4 class="title-medium">Elevated card</h4>
        <p class="body-medium">带海拔阴影的卡片，用于需要浮出背景的内容块。</p>
        <button class="btn text">操作</button>
      </article>
      <article class="card filled">
        <h4 class="title-medium">Filled card</h4>
        <p class="body-medium">填充色卡片，强调分组而不抢主色。</p>
        <button class="btn text">操作</button>
      </article>
      <article class="card outlined">
        <h4 class="title-medium">Outlined card</h4>
        <p class="body-medium">描边卡片，最轻的层级，适合列表中的次要信息。</p>
        <button class="btn text">操作</button>
      </article>
    </div>

    <h3 class="section-title">列表与开关</h3>
    <ul class="list">
      <li class="list-item">
        <span class="avatar">M3</span>
        <span class="list-text">
          <span class="title-small">动态取色</span>
          <span class="body-small">跟随壁纸生成色调，这里是手写的等价实现</span>
        </span>
        <label class="switch"><input type="checkbox" checked id="sw1"><span></span></label>
      </li>
      <li class="list-item">
        <span class="avatar alt">Aa</span>
        <span class="list-text">
          <span class="title-small">大字号排版</span>
          <span class="body-small">Display / Headline / Title / Body / Label 五档</span>
        </span>
        <label class="switch"><input type="checkbox" id="sw2"><span></span></label>
      </li>
    </ul>

    <h3 class="section-title">输入</h3>
    <label class="field">
      <input type="text" id="nameInput" placeholder=" " maxlength="24">
      <span class="field-label">你的名字</span>
      <span class="field-line"></span>
    </label>
    <p class="body-small hint" id="nameHint">最多 24 个字符</p>
  </main>

  <button class="fab" id="fab" aria-label="新建">+</button>
  <div class="snackbar" id="snackbar" hidden></div>

  <script src="app.js"></script>
</body>
</html>
`;

const materialYouCss = `:root {
  --seed: #6750a4;
  --primary: #6750a4;
  --on-primary: #ffffff;
  --primary-container: #e9ddff;
  --on-primary-container: #22005d;
  --secondary-container: #e8def8;
  --on-secondary-container: #1d192b;
  --surface: #fef7ff;
  --surface-dim: #ded8e1;
  --surface-container-low: #f7f2fa;
  --surface-container: #f3edf7;
  --surface-container-high: #ece6f0;
  --on-surface: #1d1b20;
  --on-surface-variant: #49454f;
  --outline: #79747e;
  --outline-variant: #cac4d0;
  --error: #b3261e;
  --shadow-1: 0 1px 2px rgba(0, 0, 0, .3), 0 1px 3px 1px rgba(0, 0, 0, .15);
  --shadow-2: 0 1px 2px rgba(0, 0, 0, .3), 0 2px 6px 2px rgba(0, 0, 0, .15);
  --shadow-3: 0 4px 8px 3px rgba(0, 0, 0, .15), 0 1px 3px rgba(0, 0, 0, .3);
  --font: "Roboto", "HarmonyOS Sans SC", "PingFang SC", "Noto Sans SC", system-ui, sans-serif;
}

@media (prefers-color-scheme: dark) {
  :root {
    --primary: #cfbcff;
    --on-primary: #381e72;
    --primary-container: #4f378a;
    --on-primary-container: #e9ddff;
    --secondary-container: #4a4458;
    --on-secondary-container: #e8def8;
    --surface: #141218;
    --surface-dim: #141218;
    --surface-container-low: #1d1b20;
    --surface-container: #211f26;
    --surface-container-high: #2b2930;
    --on-surface: #e6e0e9;
    --on-surface-variant: #cac4d0;
    --outline: #938f99;
    --outline-variant: #49454f;
    --shadow-1: 0 1px 3px rgba(0, 0, 0, .6);
    --shadow-2: 0 2px 6px rgba(0, 0, 0, .6);
    --shadow-3: 0 6px 16px rgba(0, 0, 0, .65);
  }
}

html.dark {
  --primary: #cfbcff;
  --on-primary: #381e72;
  --primary-container: #4f378a;
  --on-primary-container: #e9ddff;
  --secondary-container: #4a4458;
  --on-secondary-container: #e8def8;
  --surface: #141218;
  --surface-dim: #141218;
  --surface-container-low: #1d1b20;
  --surface-container: #211f26;
  --surface-container-high: #2b2930;
  --on-surface: #e6e0e9;
  --on-surface-variant: #cac4d0;
  --outline: #938f99;
  --outline-variant: #49454f;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  min-height: 100vh;
  padding-bottom: 96px;
  background: var(--surface);
  color: var(--on-surface);
  font-family: var(--font);
  -webkit-font-smoothing: antialiased;
  transition: background .25s ease, color .25s ease;
}

/* ---------- app bar ---------- */
.app-bar {
  position: sticky; top: 0; z-index: 10;
  display: flex; align-items: center; gap: 4px;
  height: 64px; padding: 0 8px;
  background: color-mix(in srgb, var(--surface) 92%, transparent);
  backdrop-filter: blur(12px);
}
.app-title { margin: 0 0 0 4px; font-size: 22px; font-weight: 500; letter-spacing: 0; }
.spacer { flex: 1; }
.icon-btn {
  width: 44px; height: 44px; flex: none;
  display: grid; place-items: center;
  border: 0; border-radius: 50%;
  background: transparent; color: var(--on-surface-variant);
  cursor: pointer; transition: background .15s;
}
.icon-btn:hover { background: color-mix(in srgb, var(--on-surface) 8%, transparent); }

/* ---------- typography scale ---------- */
.display { margin: 8px 0 12px; font-size: clamp(34px, 8vw, 45px); line-height: 1.12; font-weight: 400; letter-spacing: -.01em; }
.eyebrow { margin: 0; font-size: 14px; font-weight: 500; letter-spacing: .08em; text-transform: uppercase; color: var(--primary); }
.section-title { margin: 30px 20px 12px; font-size: 22px; font-weight: 500; }
.title-medium { margin: 0 0 6px; font-size: 16px; font-weight: 500; letter-spacing: .01em; }
.title-small { font-size: 14px; font-weight: 500; letter-spacing: .01em; }
.body-large { margin: 0 0 20px; font-size: 16px; line-height: 1.55; color: var(--on-surface-variant); }
.body-medium { margin: 0; font-size: 14px; line-height: 1.5; color: var(--on-surface-variant); }
.body-small { font-size: 12px; line-height: 1.45; color: var(--on-surface-variant); }
code { padding: 1px 6px; border-radius: 6px; background: var(--surface-container-high); font-size: .9em; }

.page { padding: 0 20px; }
.hero { padding: 12px 0 4px; }
.row { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 18px; }

/* ---------- buttons ---------- */
.btn {
  height: 44px; padding: 0 24px;
  border: 0; border-radius: 22px;
  font-family: inherit; font-size: 14px; font-weight: 500; letter-spacing: .01em;
  cursor: pointer;
  transition: box-shadow .18s, background .18s, transform .1s;
}
.btn:active { transform: scale(.98); }
.btn.filled { background: var(--primary); color: var(--on-primary); }
.btn.filled:hover { box-shadow: var(--shadow-1); }
.btn.tonal { background: var(--secondary-container); color: var(--on-secondary-container); }
.btn.text { height: 40px; padding: 0 12px; background: transparent; color: var(--primary); }
.btn.text:hover { background: color-mix(in srgb, var(--primary) 10%, transparent); }

/* ---------- chips ---------- */
.chips { display: flex; gap: 8px; overflow-x: auto; padding: 2px 0 4px; scrollbar-width: none; }
.chips::-webkit-scrollbar { display: none; }
.chip {
  flex: none; height: 32px; padding: 0 14px;
  border: 1px solid var(--outline-variant); border-radius: 8px;
  background: transparent; color: var(--on-surface-variant);
  font-family: inherit; font-size: 14px; font-weight: 500;
  cursor: pointer;
}
.chip.on { background: var(--secondary-container); color: var(--on-secondary-container); border-color: transparent; }

/* ---------- cards ---------- */
.cards { display: grid; gap: 12px; }
@media (min-width: 720px) { .cards { grid-template-columns: repeat(3, 1fr); } }
.card { padding: 16px; border-radius: 12px; }
.card.elevated { background: var(--surface-container-low); box-shadow: var(--shadow-1); }
.card.filled { background: var(--surface-container-high); }
.card.outlined { background: transparent; border: 1px solid var(--outline-variant); }
.card .btn.text { margin: 10px 0 0 -12px; }

/* ---------- list ---------- */
.list { list-style: none; margin: 0; padding: 0; }
.list-item {
  display: flex; align-items: center; gap: 16px;
  padding: 12px 4px;
}
.avatar {
  width: 40px; height: 40px; flex: none;
  display: grid; place-items: center;
  border-radius: 50%;
  background: var(--primary-container); color: var(--on-primary-container);
  font-size: 13px; font-weight: 700;
}
.avatar.alt { background: var(--secondary-container); color: var(--on-secondary-container); }
.list-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }

/* ---------- switch ---------- */
.switch { position: relative; flex: none; width: 52px; height: 32px; }
.switch input { position: absolute; opacity: 0; width: 100%; height: 100%; margin: 0; cursor: pointer; }
.switch span {
  position: absolute; inset: 0;
  border-radius: 16px; border: 2px solid var(--outline);
  background: var(--surface-container-high);
  transition: background .2s, border-color .2s;
}
.switch span::after {
  content: ''; position: absolute; left: 6px; top: 50%;
  width: 16px; height: 16px; margin-top: -8px;
  border-radius: 50%; background: var(--outline);
  transition: transform .2s, background .2s, width .2s, height .2s, margin .2s, left .2s;
}
.switch input:checked + span { background: var(--primary); border-color: var(--primary); }
.switch input:checked + span::after {
  left: 50%; top: 50%; width: 24px; height: 24px; margin-top: -12px; margin-left: -6px;
  background: var(--on-primary);
}

/* ---------- text field ---------- */
.field { position: relative; display: block; margin-top: 6px; }
.field input {
  width: 100%; height: 56px; padding: 20px 16px 6px;
  border: 0; border-radius: 4px 4px 0 0;
  background: var(--surface-container-high);
  color: var(--on-surface);
  font-family: inherit; font-size: 16px;
  outline: none;
}
.field-label {
  position: absolute; left: 16px; top: 18px;
  font-size: 16px; color: var(--on-surface-variant);
  pointer-events: none;
  transition: all .15s ease;
}
.field input:focus + .field-label,
.field input:not(:placeholder-shown) + .field-label { top: 7px; font-size: 12px; color: var(--primary); }
.field-line { position: absolute; left: 0; right: 0; bottom: 0; height: 1px; background: var(--outline); }
.field-line::after {
  content: ''; position: absolute; inset: 0;
  background: var(--primary); transform: scaleX(0); transition: transform .2s;
}
.field input:focus ~ .field-line::after { transform: scaleX(1); height: 2px; }
.hint { margin: 8px 0 0; }

/* ---------- fab ---------- */
.fab {
  position: fixed; right: 20px; bottom: 24px;
  width: 56px; height: 56px;
  border: 0; border-radius: 16px;
  background: var(--primary-container); color: var(--on-primary-container);
  font-size: 28px; line-height: 1;
  box-shadow: var(--shadow-2);
  cursor: pointer;
  transition: transform .15s, box-shadow .2s;
}
.fab:hover { box-shadow: var(--shadow-3); transform: translateY(-1px); }

/* ---------- snackbar ---------- */
.snackbar {
  position: fixed; left: 16px; right: 16px; bottom: 92px; z-index: 20;
  padding: 14px 16px; border-radius: 4px;
  background: #322f35; color: #f5eff7;
  font-size: 14px;
  box-shadow: var(--shadow-2);
  animation: snackIn .2s ease;
}
@keyframes snackIn { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }
`;

const materialYouJs = `// Material You · 交互脚本：明暗切换、开关联动、输入计数、Snackbar
(function () {
  const root = document.documentElement;
  const snackbar = document.getElementById('snackbar');
  let timer = null;

  function snack(text) {
    snackbar.textContent = text;
    snackbar.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(function () { snackbar.hidden = true; }, 2400);
  }

  // 明暗：跟随系统，可手动覆盖并记住选择
  const saved = localStorage.getItem('my-theme');
  if (saved === 'dark') root.classList.add('dark');
  if (saved === 'light') root.classList.remove('dark');

  document.getElementById('themeBtn').addEventListener('click', function () {
    const dark = root.classList.toggle('dark');
    localStorage.setItem('my-theme', dark ? 'dark' : 'light');
    snack(dark ? '已切换到深色' : '已切换到浅色');
  });

  document.getElementById('moreBtn').addEventListener('click', function () {
    snack('这里可以放设置、分享之类的入口');
  });

  document.getElementById('ctaBtn').addEventListener('click', function () {
    snack('按钮的涟漪和水波纹可以自己加，M3 默认 48dp 触控区已经备好');
  });

  // 开关联动：第二个开关控制正文字号
  const sw2 = document.getElementById('sw2');
  sw2.addEventListener('change', function () {
    document.querySelectorAll('.body-medium, .body-large').forEach(function (el) {
      el.style.fontSize = sw2.checked ? '17px' : '';
    });
    snack(sw2.checked ? '已放大正文' : '已恢复正文');
  });

  document.getElementById('sw1').addEventListener('change', function (e) {
    snack(e.target.checked ? '动态取色已开启' : '动态取色已关闭');
  });

  // 输入框计数
  const input = document.getElementById('nameInput');
  const hint = document.getElementById('nameHint');
  input.addEventListener('input', function () {
    hint.textContent = input.value ? input.value.length + ' / 24 个字符' : '最多 24 个字符';
  });

  document.getElementById('fab').addEventListener('click', function () {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  document.querySelectorAll('.chip').forEach(function (chip) {
    chip.addEventListener('click', function () {
      document.querySelectorAll('.chip').forEach(function (c) { c.classList.remove('on'); });
      chip.classList.add('on');
    });
  });
})();
`;

const markdownHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>Markdown 笔记</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <header class="bar">
    <div class="bar-doc">
      <span class="dot"></span>
      <strong id="docName">notes.md</strong>
      <span class="state" id="saveState">已保存</span>
    </div>
    <div class="seg" role="tablist" aria-label="视图模式">
      <button class="seg-btn on" data-mode="split" role="tab">分栏</button>
      <button class="seg-btn" data-mode="edit" role="tab">编辑</button>
      <button class="seg-btn" data-mode="view" role="tab">预览</button>
    </div>
  </header>

  <div class="tools" id="tools" aria-label="Markdown 工具栏">
    <button data-md="h1" title="一级标题">H1</button>
    <button data-md="h2" title="二级标题">H2</button>
    <button data-md="bold" title="加粗"><b>B</b></button>
    <button data-md="italic" title="斜体"><i>I</i></button>
    <button data-md="code" title="行内代码">&lt;/&gt;</button>
    <button data-md="quote" title="引用">❝</button>
    <button data-md="ul" title="无序列表">• 列表</button>
    <button data-md="ol" title="有序列表">1. 列表</button>
    <button data-md="link" title="链接">链接</button>
    <button data-md="hr" title="分隔线">――</button>
  </div>

  <main class="pane" id="pane" data-mode="split">
    <textarea id="editor" spellcheck="false" placeholder="在这里写 Markdown，右侧实时看效果…"></textarea>
    <article class="preview" id="preview"></article>
  </main>

  <footer class="status">
    <span id="statChars">0 字</span>
    <span class="sep">·</span>
    <span id="statLines">0 行</span>
    <span class="sep">·</span>
    <span id="statTime">自动保存</span>
  </footer>

  <div class="snackbar" id="snackbar" hidden></div>
  <script src="app.js"></script>
</body>
</html>
`;

const markdownCss = `:root {
  --bg: #ffffff;
  --bg-soft: #f6f7fb;
  --line: #e3e7ef;
  --ink: #1c2333;
  --ink-soft: #5c6879;
  --accent: #3b6ef5;
  --code-bg: #f1f4fa;
  --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #10141c;
    --bg-soft: #171d28;
    --line: #26303f;
    --ink: #e6ecf6;
    --ink-soft: #94a3b8;
    --accent: #7aa2ff;
    --code-bg: #1b2230;
  }
}

* { box-sizing: border-box; }

html, body { height: 100%; }

body {
  margin: 0;
  display: flex; flex-direction: column;
  background: var(--bg);
  color: var(--ink);
  font-family: -apple-system, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
}

/* ---------- top bar ---------- */
.bar {
  flex: none;
  display: flex; align-items: center; gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--line);
  background: var(--bg);
}
@media (max-width: 480px) {
  .bar { flex-wrap: wrap; row-gap: 8px; padding: 10px 12px 8px; }
  .bar-doc { flex: 1 1 100%; }
  .seg { width: 100%; }
  .seg-btn { flex: 1; padding: 0 8px; }
}
.bar-doc { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
.bar-doc .dot { width: 9px; height: 9px; flex: none; border-radius: 50%; background: var(--accent); }
#docName { font-size: 14.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.state { flex: none; font-size: 11.5px; color: var(--ink-soft); }

.seg { flex: none; display: flex; gap: 2px; padding: 3px; border-radius: 11px; background: var(--bg-soft); }
.seg-btn {
  height: 30px; padding: 0 12px;
  border: 0; border-radius: 9px;
  background: transparent; color: var(--ink-soft);
  font-family: inherit; font-size: 12.5px; font-weight: 600;
  cursor: pointer;
}
.seg-btn.on { background: var(--bg); color: var(--ink); box-shadow: 0 1px 3px rgba(15, 23, 42, .12); }

/* ---------- toolbar ---------- */
.tools {
  flex: none;
  display: flex; gap: 6px;
  padding: 8px 12px;
  overflow-x: auto; scrollbar-width: none;
  border-bottom: 1px solid var(--line);
  background: var(--bg-soft);
}
.tools::-webkit-scrollbar { display: none; }
.tools button {
  flex: none; height: 32px; min-width: 36px; padding: 0 10px;
  border: 1px solid var(--line); border-radius: 9px;
  background: var(--bg); color: var(--ink);
  font-family: var(--mono); font-size: 12.5px; font-weight: 600;
  cursor: pointer;
}
.tools button:active { background: var(--code-bg); }

/* ---------- panes ---------- */
.pane {
  flex: 1 1 auto; min-height: 0;
  display: flex;
}
#editor {
  flex: 1 1 50%;
  min-width: 0; height: 100%;
  padding: 16px;
  border: 0; outline: none; resize: none;
  background: var(--bg);
  color: var(--ink);
  font-family: var(--mono); font-size: 13.5px; line-height: 1.75;
  -webkit-overflow-scrolling: touch;
}
.preview {
  flex: 1 1 50%;
  min-width: 0; height: 100%;
  padding: 20px 18px 60px;
  overflow-y: auto;
  border-left: 1px solid var(--line);
  background: var(--bg);
  font-size: 15px; line-height: 1.78;
  -webkit-overflow-scrolling: touch;
}

/* mode switching */
.pane[data-mode="edit"] .preview { display: none; }
.pane[data-mode="edit"] #editor { flex-basis: 100%; }
.pane[data-mode="view"] #editor { display: none; }
.pane[data-mode="view"] .preview { flex-basis: 100%; border-left: 0; }
/* 窄屏：分栏改为上下堆叠，边写边看 */
@media (max-width: 760px) {
  .pane[data-mode="split"] { flex-direction: column; }
  .pane[data-mode="split"] #editor { flex: 1 1 50%; border-bottom: 1px solid var(--line); }
  .pane[data-mode="split"] .preview { flex: 1 1 50%; border-left: 0; padding-top: 14px; }
}

/* ---------- markdown output ---------- */
.preview > *:first-child { margin-top: 0; }
.preview h1 { font-size: 26px; line-height: 1.3; margin: 26px 0 12px; letter-spacing: -.01em; }
.preview h2 { font-size: 21px; margin: 24px 0 10px; }
.preview h3 { font-size: 17.5px; margin: 20px 0 8px; }
.preview h1, .preview h2 { padding-bottom: 6px; border-bottom: 1px solid var(--line); }
.preview p { margin: 12px 0; }
.preview a { color: var(--accent); text-decoration: none; border-bottom: 1px solid color-mix(in srgb, var(--accent) 40%, transparent); }
.preview code {
  padding: 2px 5px; border-radius: 5px;
  background: var(--code-bg);
  font-family: var(--mono); font-size: .86em;
}
.preview pre {
  margin: 14px 0; padding: 14px 16px;
  border-radius: 12px; overflow-x: auto;
  background: var(--code-bg);
}
.preview pre code { padding: 0; background: none; font-size: 12.5px; line-height: 1.7; }
.preview blockquote {
  margin: 14px 0; padding: 2px 16px;
  border-left: 3px solid var(--accent);
  color: var(--ink-soft);
}
.preview ul, .preview ol { margin: 12px 0; padding-left: 24px; }
.preview li { margin: 5px 0; }
.preview hr { height: 1px; margin: 22px 0; border: 0; background: var(--line); }
.preview img { max-width: 100%; border-radius: 10px; }
.preview table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 14px; }
.preview th, .preview td { padding: 8px 10px; border: 1px solid var(--line); text-align: left; }
.preview th { background: var(--bg-soft); font-weight: 700; }
.preview input[type="checkbox"] { margin-right: 6px; }
.preview .task { list-style: none; margin-left: -20px; }

/* ---------- status ---------- */
.status {
  flex: none;
  display: flex; align-items: center; gap: 8px;
  padding: 7px 14px calc(7px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--line);
  background: var(--bg-soft);
  color: var(--ink-soft);
  font-size: 11.5px;
}
.sep { opacity: .5; }

.snackbar {
  position: fixed; left: 50%; bottom: 56px; transform: translateX(-50%);
  padding: 10px 16px; border-radius: 999px;
  background: #1f2733; color: #f3f6fb;
  font-size: 13px; white-space: nowrap;
  box-shadow: 0 8px 24px rgba(9, 14, 24, .3);
  animation: snackIn .18s ease;
}
@keyframes snackIn { from { opacity: 0; transform: translate(-50%, 8px); } to { opacity: 1; transform: translate(-50%, 0); } }
`;

const markdownJs = `// Markdown 编辑器 · 实时预览 + 自动保存（零依赖，约 150 行）
(function () {
  const KEY = 'webneo.markdown.notes';
  const SAMPLE = [
    '# Markdown 笔记',
    '',
    '左边写，右边看。这份文件会自动存进 WebNeo 本地存储，关掉再打开还在。',
    '',
    '## 支持的语法',
    '',
    '- **加粗**、*斜体*、~~删除线~~、\`行内代码\`',
    '- [链接](https://developer.mozilla.org/) 与图片',
    '- 无序列表 / 有序列表 / 任务列表',
    '- 引用、分隔线、代码块、表格',
    '',
    '> 提示：手机上点顶部的「编辑 / 预览」可以单栏切换。',
    '',
    '### 代码块',
    '',
    '\`\`\`js',
    'function hello(name) {',
    '  return \`你好，\${name}\`;',
    '}',
    '\`\`\`',
    '',
    '### 任务列表',
    '',
    '- [x] 打开 WebNeo',
    '- [x] 新建 Markdown 模板',
    '- [ ] 写点自己的东西',
    '',
    '### 表格',
    '',
    '| 语法 | 效果 |',
    '| --- | --- |',
    '| \`**粗**\` | 加粗 |',
    '| \`\` \`码\` \`\` | 行内代码 |',
    ''
  ].join('\\n');

  const editor = document.getElementById('editor');
  const preview = document.getElementById('preview');
  const pane = document.getElementById('pane');
  const snackbar = document.getElementById('snackbar');
  const saveState = document.getElementById('saveState');
  const statChars = document.getElementById('statChars');
  const statLines = document.getElementById('statLines');
  const statTime = document.getElementById('statTime');

  let snackTimer = null;
  function snack(text) {
    snackbar.textContent = text;
    snackbar.hidden = false;
    clearTimeout(snackTimer);
    snackTimer = setTimeout(function () { snackbar.hidden = true; }, 1800);
  }

  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // 行内语法：先挖出行内代码，避免里面的符号被继续解析
  function inline(text) {
    const codes = [];
    let s = text.replace(/\`([^\`]+)\`/g, function (_, code) {
      codes.push('<code>' + esc(code) + '</code>');
      return '\\u0000' + (codes.length - 1) + '\\u0000';
    });
    s = esc(s);
    s = s.replace(/!\\[([^\\]]*)\\]\\(([^)\\s]+)\\)/g, '<img alt="$1" src="$2">');
    s = s.replace(/\\[([^\\]]+)\\]\\(([^)\\s]+)\\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>');
    s = s.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[\\s(（])[*_]([^*_\\n]+)[*_]/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    return s.replace(/\\u0000(\\d+)\\u0000/g, function (_, i) { return codes[Number(i)]; });
  }

  function parseTable(lines, start) {
    const head = lines[start];
    const divider = lines[start + 1] || '';
    if (!/^\\s*\\|?[\\s:-|]+\\|[\\s:-|]*$/.test(divider)) return null;
    const cells = function (row) {
      return row.replace(/^\\s*\\|/, '').replace(/\\|\\s*$/, '').split('|').map(function (c) { return c.trim(); });
    };
    const cols = cells(head).length;
    let html = '<table><thead><tr>';
    cells(head).forEach(function (c) { html += '<th>' + inline(c) + '</th>'; });
    html += '</tr></thead><tbody>';
    let i = start + 2;
    while (i < lines.length && /\\|/.test(lines[i]) && lines[i].trim()) {
      html += '<tr>';
      const row = cells(lines[i]);
      for (let c = 0; c < cols; c++) html += '<td>' + inline(row[c] || '') + '</td>';
      html += '</tr>';
      i++;
    }
    return { html: html + '</tbody></table>', next: i };
  }

  function render(src) {
    const lines = src.replace(/\\r\\n?/g, '\\n').split('\\n');
    const out = [];
    let i = 0;
    const paragraph = [];
    function flush() {
      if (!paragraph.length) return;
      out.push('<p>' + inline(paragraph.join(' ')) + '</p>');
      paragraph.length = 0;
    }

    while (i < lines.length) {
      const line = lines[i];

      // 代码块
      const fence = line.match(/^\\s*\`\`\`(\\w*)\\s*$/);
      if (fence) {
        flush();
        const lang = fence[1];
        const body = [];
        i++;
        while (i < lines.length && !/^\\s*\`\`\`\\s*$/.test(lines[i])) { body.push(lines[i]); i++; }
        i++;
        out.push('<pre><code' + (lang ? ' class="lang-' + lang + '"' : '') + '>' + esc(body.join('\\n')) + '</code></pre>');
        continue;
      }

      if (!line.trim()) { flush(); i++; continue; }

      // 分隔线
      if (/^\\s*([-*_])\\s*(\\1\\s*){2,}$/.test(line)) { flush(); out.push('<hr>'); i++; continue; }

      // 标题
      const h = line.match(/^(#{1,6})\\s+(.*)$/);
      if (h) { flush(); const lv = h[1].length; out.push('<h' + lv + '>' + inline(h[2].trim()) + '</h' + lv + '>'); i++; continue; }

      // 引用
      if (/^\\s*>\\s?/.test(line)) {
        flush();
        const body = [];
        while (i < lines.length && /^\\s*>\\s?/.test(lines[i])) { body.push(lines[i].replace(/^\\s*>\\s?/, '')); i++; }
        out.push('<blockquote><p>' + inline(body.join(' ')) + '</p></blockquote>');
        continue;
      }

      // 表格
      if (/\\|/.test(line) && /^\\s*\\|?[\\s:-|]+\\|[\\s:-|]*$/.test(lines[i + 1] || '')) {
        flush();
        const table = parseTable(lines, i);
        if (table) { out.push(table.html); i = table.next; continue; }
      }

      // 任务 / 无序 / 有序列表
      const task = line.match(/^\\s*[-*+]\\s+\\[([ xX])\\]\\s+(.*)$/);
      const ul = line.match(/^\\s*[-*+]\\s+(.*)$/);
      const ol = line.match(/^\\s*\\d+[.)]\\s+(.*)$/);
      if (task || ul || ol) {
        flush();
        const ordered = !!ol && !ul && !task;
        const items = [];
        while (i < lines.length) {
          const l = lines[i];
          const t = l.match(/^\\s*[-*+]\\s+\\[([ xX])\\]\\s+(.*)$/);
          const u = l.match(/^\\s*[-*+]\\s+(.*)$/);
          const o = l.match(/^\\s*\\d+[.)]\\s+(.*)$/);
          if (!t && !u && !o) break;
          if (ordered ? !o : !(u || t)) break;
          if (t) {
            items.push('<li class="task"><input type="checkbox" disabled' + (t[1].toLowerCase() === 'x' ? ' checked' : '') + '>' + inline(t[2]) + '</li>');
          } else {
            items.push('<li>' + inline((o || u)[1]) + '</li>');
          }
          i++;
        }
        out.push(ordered ? '<ol>' + items.join('') + '</ol>' : '<ul>' + items.join('') + '</ul>');
        continue;
      }

      paragraph.push(line.trim());
      i++;
    }
    flush();
    return out.join('\\n') || '<p style="color:var(--ink-soft)">还没有内容，从左侧开始写吧。</p>';
  }

  let saveTimer = null;
  function updateStats(src) {
    statChars.textContent = src.replace(/\\s/g, '').length + ' 字';
    statLines.textContent = src.split('\\n').length + ' 行';
  }

  function refresh() {
    const src = editor.value;
    preview.innerHTML = render(src);
    updateStats(src);
    saveState.textContent = '编辑中…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      localStorage.setItem(KEY, src);
      saveState.textContent = '已保存';
      const now = new Date();
      statTime.textContent = '自动保存 ' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    }, 400);
  }

  // 初始化内容
  editor.value = localStorage.getItem(KEY) || SAMPLE;
  refresh();

  editor.addEventListener('input', refresh);

  // Tab 键缩进两个空格
  editor.addEventListener('keydown', function (e) {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    editor.value = editor.value.slice(0, start) + '  ' + editor.value.slice(end);
    editor.selectionStart = editor.selectionEnd = start + 2;
    refresh();
  });

  // 视图模式
  document.querySelectorAll('.seg-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.seg-btn').forEach(function (b) { b.classList.remove('on'); });
      btn.classList.add('on');
      pane.dataset.mode = btn.dataset.mode;
      if (btn.dataset.mode === 'view') preview.scrollTop = 0;
    });
  });

  // 工具栏：包一层语法或插入一段模板
  const WRAP = {
    bold: ['**', '**', '加粗文字'],
    italic: ['*', '*', '斜体文字'],
    code: ['\`', '\`', 'code'],
    h1: ['# ', '', '标题'],
    h2: ['## ', '', '小标题'],
    quote: ['> ', '', '引用内容'],
    ul: ['- ', '', '列表项'],
    ol: ['1. ', '', '列表项'],
    link: ['[', '](https://)', '链接文字']
  };

  function wrap(kind) {
    const conf = WRAP[kind];
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    const value = editor.value;
    let selected = value.slice(start, end);
    if (!selected) selected = conf[2];
    const before = value.slice(0, start);
    const lineStart = before.lastIndexOf('\\n') + 1;
    const prefix = /^(h1|h2|quote|ul|ol)$/.test(kind) && start === lineStart ? '' : (conf[1] ? conf[1] : '');
    const insert = conf[0] + selected + conf[1];
    editor.value = value.slice(0, start) + insert + value.slice(end);
    editor.selectionStart = start + conf[0].length;
    editor.selectionEnd = start + conf[0].length + selected.length;
    editor.focus();
    refresh();
  }

  document.querySelectorAll('.tools button').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const kind = btn.dataset.md;
      if (kind === 'hr') {
        const pos = editor.selectionStart;
        editor.value = editor.value.slice(0, pos) + '\\n---\\n' + editor.value.slice(pos);
        editor.selectionStart = editor.selectionEnd = pos + 5;
        editor.focus();
        refresh();
        return;
      }
      wrap(kind);
    });
  });

  // 快捷键：Ctrl/Cmd + B / I / S
  document.addEventListener('keydown', function (e) {
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === 'b') { e.preventDefault(); wrap('bold'); }
    if (k === 'i') { e.preventDefault(); wrap('italic'); }
    if (k === 's') {
      e.preventDefault();
      localStorage.setItem(KEY, editor.value);
      saveState.textContent = '已保存';
      snack('已保存到本地');
    }
  });
})();
`;

const markdownDoc = `# 欢迎使用 Markdown 笔记

这是一个开箱即用的 Markdown 编辑页：**左边写、右边看**，内容自动保存在本地。

## 你可以

1. 直接改这份 \`notes.md\`，右侧会实时渲染
2. 用顶部工具栏插入标题、列表、引用、代码
3. 在手机上切换「编辑 / 预览」单栏模式
4. 把文件复制一份，当作自己的笔记模板

> 所有渲染都在 WebNeo 里完成，不依赖任何第三方库。

## 常用语法速查

| 写法 | 效果 |
| --- | --- |
| \`**粗体**\` | 粗体 |
| \`*斜体*\` | 斜体 |
| \`~~删除~~\` | 删除线 |
| \`\` \`代码\` \`\` | 行内代码 |
| \`[文字](链接)\` | 超链接 |

- [x] 打开 WebNeo
- [ ] 写点自己的东西
`;

/* ------------------------------------------------------------------ */

/** Template categories shown as groups in the "工程模板" chooser. */
export const TEMPLATE_CATEGORIES = [
  { id: 'html', name: 'HTML', icon: 'language', desc: '静态网页与前端项目' },
  { id: 'php', name: 'PHP', icon: 'terminal', desc: '内置 PHP 8.4 运行时，可直接写服务端逻辑' },
];

const HTML_TEMPLATES = [
  {
    id: 'blank', category: 'html', name: '空白项目', icon: 'note_add', accent: 'linear-gradient(135deg,#5f6368,#9aa0a6)',
    desc: '一个干净的起点：index.html + styles.css + app.js。',
    files: { 'index.html': blankHtml, 'styles.css': blankCss, 'app.js': blankJs },
  },
  {
    id: 'material-you', category: 'html', name: 'Material You', icon: 'palette', accent: 'linear-gradient(135deg,#6750a4,#7d5260)',
    desc: '内置 MD3，直接写出谷歌标准的 UI。',
    files: { 'index.html': materialYouHtml, 'styles.css': materialYouCss, 'app.js': materialYouJs },
  },
  {
    id: 'todo', category: 'html', name: 'Flow 清单', icon: 'task_alt', accent: 'linear-gradient(135deg,#6750d8,#9c8cff)',
    desc: '可用的待办应用：新增、完成、筛选、进度与本地存储。',
    files: { 'index.html': todoHtml, 'styles.css': todoCss, 'app.js': todoJs },
  },
  {
    id: 'markdown', category: 'html', name: 'Markdown 编辑器', icon: 'article', accent: 'linear-gradient(135deg,#2f6df6,#18b6c9)',
    desc: '一个 Markdown 编辑页，支持可视化观看。',
    files: { 'index.html': markdownHtml, 'styles.css': markdownCss, 'app.js': markdownJs, 'notes.md': markdownDoc },
  },
];

export const TEMPLATES = [...HTML_TEMPLATES, ...PHP_TEMPLATES];

export function getTemplate(id) {
  return TEMPLATES.find((t) => t.id === id) || TEMPLATES[0];
}

/** Templates grouped by category, in display order. */
export function templateGroups() {
  return TEMPLATE_CATEGORIES.map((cat) => ({
    ...cat,
    templates: TEMPLATES.filter((t) => (t.category || 'html') === cat.id),
  })).filter((g) => g.templates.length > 0);
}

/**
 * Materialize a template's files for a brand-new project: PHP templates may reference the
 * placeholder DB name `__WEBNEO_DB__`; give each project its own IndexedDB database.
 */
export function instantiateTemplateFiles(tpl, uniqueSuffix) {
  const files = { ...(tpl?.files || {}) };
  if (tpl && tpl.category !== 'php') return files;
  const suffix = String(uniqueSuffix || Date.now().toString(36)).replace(/[^a-z0-9_]/gi, '');
  for (const [path, content] of Object.entries(files)) {
    if (typeof content === 'string' && content.includes('__WEBNEO_DB__')) {
      files[path] = content.replaceAll('__WEBNEO_DB__', 'webneo_' + suffix);
    }
  }
  return files;
}

/* ------------------------------------------------------------------ */
/* UI snippets for the "UI 片段库" plugin                                */
/* ------------------------------------------------------------------ */
export const UI_SNIPPETS = [
  {
    id: 'hero', name: 'Hero 首屏', icon: 'rocket_launch',
    html: `\n<section class="hero-section" style="padding:72px 24px;text-align:center;background:linear-gradient(160deg,#5e5ce6,#8b5cf6 55%,#06b6d4);color:#fff">
  <p style="margin:0 0 12px;font-size:13px;letter-spacing:.12em;opacity:.85;font-weight:700">全新上线</p>
  <h1 style="margin:0 0 14px;font-size:40px;line-height:1.15;letter-spacing:-.02em">让想法快速变成网页</h1>
  <p style="margin:0 auto 26px;max-width:460px;font-size:16px;line-height:1.7;opacity:.88">在这里写一句简洁有力的副标题，说明产品为谁解决了什么问题。</p>
  <a href="#" style="display:inline-block;padding:13px 28px;border-radius:999px;background:#fff;color:#4f46e5;font-weight:700;text-decoration:none">立即开始</a>
</section>`,
  },
  {
    id: 'nav', name: '顶部导航栏', icon: 'menu',
    html: `\n<header style="display:flex;align-items:center;justify-content:space-between;padding:14px 22px;background:#fff;border-bottom:1px solid rgba(0,0,0,.08)">
  <a href="#" style="font-weight:800;font-size:18px;color:#111;text-decoration:none">品牌名称</a>
  <nav style="display:flex;gap:20px;font-size:14px">
    <a href="#" style="color:#555;text-decoration:none">功能</a>
    <a href="#" style="color:#555;text-decoration:none">案例</a>
    <a href="#" style="color:#555;text-decoration:none">关于</a>
  </nav>
  <a href="#" style="padding:8px 16px;border-radius:999px;background:#111;color:#fff;font-size:13px;font-weight:600;text-decoration:none">联系我们</a>
</header>`,
  },
  {
    id: 'cards', name: '三列特性卡片', icon: 'widgets',
    html: `\n<section style="padding:56px 22px;background:#faf9ff">
  <h2 style="margin:0 0 30px;text-align:center;font-size:30px;letter-spacing:-.02em;color:#1b1830">核心功能</h2>
  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:18px;max-width:1040px;margin:0 auto">
    <article style="padding:26px 22px;border-radius:20px;background:#fff;border:1px solid rgba(27,24,48,.08)">
      <div style="font-size:26px;margin-bottom:12px">⚡</div>
      <h3 style="margin:0 0 8px;font-size:18px;color:#1b1830">极速上手</h3>
      <p style="margin:0;color:#6b6880;font-size:14px;line-height:1.7">开箱即用的模板与组件，几分钟内完成第一个页面。</p>
    </article>
    <article style="padding:26px 22px;border-radius:20px;background:#fff;border:1px solid rgba(27,24,48,.08)">
      <div style="font-size:26px;margin-bottom:12px">🎨</div>
      <h3 style="margin:0 0 8px;font-size:18px;color:#1b1830">自由定制</h3>
      <p style="margin:0;color:#6b6880;font-size:14px;line-height:1.7">可视化调整样式，也可以直接修改源码，掌控每一个细节。</p>
    </article>
    <article style="padding:26px 22px;border-radius:20px;background:#fff;border:1px solid rgba(27,24,48,.08)">
      <div style="font-size:26px;margin-bottom:12px">🚀</div>
      <h3 style="margin:0 0 8px;font-size:18px;color:#1b1830">一键发布</h3>
      <p style="margin:0;color:#6b6880;font-size:14px;line-height:1.7">打包成可安装的 WebApp，像原生应用一样离线使用。</p>
    </article>
  </div>
</section>`,
  },
  {
    id: 'pricing', name: '价格方案', icon: 'storefront',
    html: `\n<section style="padding:56px 22px;background:#f5f3ff">
  <h2 style="margin:0 0 28px;text-align:center;font-size:30px;letter-spacing:-.02em;color:#1b1830">简单透明的价格</h2>
  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:18px;max-width:900px;margin:0 auto">
    <div style="padding:28px 24px;border-radius:22px;background:#fff;border:1px solid rgba(27,24,48,.08)">
      <h3 style="margin:0 0 6px;font-size:17px;color:#1b1830">个人版</h3>
      <p style="margin:0 0 18px;font-size:34px;font-weight:900;color:#1b1830">免费</p>
      <ul style="margin:0 0 22px;padding:0 0 0 18px;color:#6b6880;font-size:14px;line-height:2">
        <li>3 个网页项目</li><li>基础模板</li><li>本地导出</li>
      </ul>
      <a href="#" style="display:block;text-align:center;padding:11px;border-radius:999px;border:1px solid #1b1830;color:#1b1830;text-decoration:none;font-weight:700;font-size:14px">开始使用</a>
    </div>
    <div style="padding:28px 24px;border-radius:22px;background:#1b1830;color:#fff">
      <h3 style="margin:0 0 6px;font-size:17px">专业版</h3>
      <p style="margin:0 0 18px;font-size:34px;font-weight:900">¥29<span style="font-size:14px;font-weight:500;opacity:.7"> / 月</span></p>
      <ul style="margin:0 0 22px;padding:0 0 0 18px;opacity:.82;font-size:14px;line-height:2">
        <li>无限项目</li><li>全部高级组件</li><li>AI 辅助与插件</li>
      </ul>
      <a href="#" style="display:block;text-align:center;padding:11px;border-radius:999px;background:#8b7bff;color:#fff;text-decoration:none;font-weight:700;font-size:14px">升级专业版</a>
    </div>
  </div>
</section>`,
  },
  {
    id: 'form', name: '联系表单', icon: 'edit_note',
    html: `\n<section style="padding:56px 22px;background:#fff">
  <form style="max-width:520px;margin:0 auto;padding:30px 26px;border-radius:24px;background:#faf9ff;border:1px solid rgba(27,24,48,.08);display:grid;gap:16px">
    <h2 style="margin:0;font-size:26px;color:#1b1830">给我们留言</h2>
    <label style="display:grid;gap:6px;font-size:13px;font-weight:600;color:#4b4763">姓名
      <input type="text" placeholder="怎么称呼你" style="padding:12px 14px;border-radius:12px;border:1px solid #d9d5ea;font-size:15px;background:#fff;outline:none">
    </label>
    <label style="display:grid;gap:6px;font-size:13px;font-weight:600;color:#4b4763">邮箱
      <input type="email" placeholder="you@example.com" style="padding:12px 14px;border-radius:12px;border:1px solid #d9d5ea;font-size:15px;background:#fff;outline:none">
    </label>
    <label style="display:grid;gap:6px;font-size:13px;font-weight:600;color:#4b4763">想聊些什么
      <textarea rows="4" placeholder="写下你的想法…" style="padding:12px 14px;border-radius:12px;border:1px solid #d9d5ea;font-size:15px;background:#fff;outline:none;resize:vertical"></textarea>
    </label>
    <button type="submit" style="padding:13px;border:0;border-radius:999px;background:#6750d8;color:#fff;font-size:15px;font-weight:700;cursor:pointer">发送留言</button>
  </form>
</section>`,
  },
  {
    id: 'stats', name: '数据亮点', icon: 'speed',
    html: `\n<section style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px;padding:36px 22px;max-width:960px;margin:0 auto;text-align:center">
  <div style="padding:20px;border-radius:20px;background:#eef0ff"><div style="font-size:34px;font-weight:900;color:#4338ca">99.9%</div><div style="margin-top:4px;font-size:13px;color:#6b6880">服务可用性</div></div>
  <div style="padding:20px;border-radius:20px;background:#e7faf4"><div style="font-size:34px;font-weight:900;color:#0f766e">120万</div><div style="margin-top:4px;font-size:13px;color:#6b6880">每月活跃用户</div></div>
  <div style="padding:20px;border-radius:20px;background:#fff1ef"><div style="font-size:34px;font-weight:900;color:#c2410c">4.9</div><div style="margin-top:4px;font-size:13px;color:#6b6880">应用商店评分</div></div>
</section>`,
  },
  {
    id: 'faq', name: '常见问题', icon: 'forum',
    html: `\n<section style="padding:56px 22px;background:#faf9ff">
  <h2 style="margin:0 0 26px;text-align:center;font-size:30px;letter-spacing:-.02em;color:#1b1830">常见问题</h2>
  <div style="max-width:640px;margin:0 auto;display:grid;gap:12px">
    <details style="padding:16px 20px;border-radius:16px;background:#fff;border:1px solid rgba(27,24,48,.08)" open>
      <summary style="font-weight:700;font-size:15px;color:#1b1830;cursor:pointer">这个产品适合谁？</summary>
      <p style="margin:10px 0 0;color:#6b6880;font-size:14px;line-height:1.7">适合想要快速做出网页的个人、独立开发者和小团队。</p>
    </details>
    <details style="padding:16px 20px;border-radius:16px;background:#fff;border:1px solid rgba(27,24,48,.08)">
      <summary style="font-weight:700;font-size:15px;color:#1b1830;cursor:pointer">可以离线使用吗？</summary>
      <p style="margin:10px 0 0;color:#6b6880;font-size:14px;line-height:1.7">可以。打包成 WebApp 后，所有资源都会缓存在本地。</p>
    </details>
    <details style="padding:16px 20px;border-radius:16px;background:#fff;border:1px solid rgba(27,24,48,.08)">
      <summary style="font-weight:700;font-size:15px;color:#1b1830;cursor:pointer">如何联系支持？</summary>
      <p style="margin:10px 0 0;color:#6b6880;font-size:14px;line-height:1.7">直接回复你收到的邮件，我们通常在一个工作日内答复。</p>
    </details>
  </div>
</section>`,
  },
  {
    id: 'footer', name: '页脚', icon: 'layers',
    html: `\n<footer style="padding:36px 22px;background:#1b1830;color:#cfcae6;font-size:13px">
  <div style="max-width:1040px;margin:0 auto;display:flex;flex-wrap:wrap;gap:16px;align-items:center;justify-content:space-between">
    <span style="font-weight:800;color:#fff;font-size:15px">品牌名称</span>
    <nav style="display:flex;gap:18px;flex-wrap:wrap">
      <a href="#" style="color:#cfcae6;text-decoration:none">关于我们</a>
      <a href="#" style="color:#cfcae6;text-decoration:none">隐私政策</a>
      <a href="#" style="color:#cfcae6;text-decoration:none">服务条款</a>
    </nav>
    <span>© 2026 品牌名称 · 保留所有权利</span>
  </div>
</footer>`,
  },
];

/* Components inserted from the visual editor "组件" tab */
export const VISUAL_COMPONENTS = [
  { id: 'h1', label: '大标题', icon: 'text_fields', html: `<h1 style="margin:18px 0;font-size:38px;line-height:1.2;letter-spacing:-.02em">这里是标题</h1>` },
  { id: 'h2', label: '小标题', icon: 'format_size', html: `<h2 style="margin:16px 0;font-size:26px;line-height:1.3">小标题文字</h2>` },
  { id: 'p', label: '段落', icon: 'notes', html: `<p style="margin:12px 0;font-size:16px;line-height:1.7">这是一段正文内容，点击即可修改文字。可以自由调整颜色、字号和间距。</p>` },
  { id: 'btn', label: '按钮', icon: 'smart_button', html: `<button style="display:inline-block;padding:12px 24px;border:0;border-radius:999px;background:#6750d8;color:#ffffff;font-size:15px;font-weight:700;cursor:pointer">按钮文字</button>` },
  { id: 'link', label: '链接', icon: 'link', html: `<a href="#" style="color:#6750d8;font-size:16px;font-weight:600;text-decoration:underline">一个链接</a>` },
  { id: 'img', label: '图片', icon: 'image', html: `<img src="https://picsum.photos/seed/webneo/800/500" alt="示例图片" style="display:block;width:100%;height:auto;border-radius:16px">` },
  { id: 'box', label: '容器', icon: 'rectangle', html: `<div style="padding:24px;border-radius:18px;background:#f4f2fb;border:1px solid rgba(0,0,0,.06)">容器内容</div>` },
  { id: 'card', label: '卡片', icon: 'style', html: `<div style="padding:24px;border-radius:20px;background:#ffffff;border:1px solid rgba(0,0,0,.08);box-shadow:0 10px 30px rgba(0,0,0,.08)"><h3 style="margin:0 0 8px;font-size:20px">卡片标题</h3><p style="margin:0;color:#6b6880;font-size:15px;line-height:1.7">卡片描述文字，适合展示功能、产品或文章摘要。</p></div>` },
  { id: 'input', label: '输入框', icon: 'input', html: `<input type="text" placeholder="请输入内容…" style="display:block;width:100%;padding:12px 14px;border:1px solid #d0cce0;border-radius:12px;font-size:15px;background:#ffffff;color:#1b1830">` },
  { id: 'textarea', label: '文本域', icon: 'edit_note', html: `<textarea rows="4" placeholder="写下你的想法…" style="display:block;width:100%;padding:12px 14px;border:1px solid #d0cce0;border-radius:12px;font-size:15px;background:#ffffff;color:#1b1830;resize:vertical"></textarea>` },
  { id: 'list', label: '列表', icon: 'format_list_bulleted', html: `<ul style="margin:12px 0;padding-left:22px;font-size:16px;line-height:1.9"><li>列表项目一</li><li>列表项目二</li><li>列表项目三</li></ul>` },
  { id: 'hr', label: '分割线', icon: 'horizontal_rule', html: `<hr style="border:0;height:1px;background:rgba(0,0,0,.12);margin:24px 0">` },
];