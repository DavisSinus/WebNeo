// WebNeo · PHP starter templates (category: PHP)
// Each PHP template is self-contained: a runnable entry script plus shared styles.
// `__WEBNEO_DB__` in the PDO template is replaced with a unique database name at project
// creation time (see instantiateTemplateFiles in app.js).

const phpBlankPhp = `<?php
// WebNeo · PHP 空白模板
// 预览时由 WebNeo 内置的 PHP 8.4 运行时执行：echo 和短标签输出的内容就是页面。
$title = '我的第一个 PHP 页面';
$now = date('Y-m-d H:i:s');
$name = trim((string)($_GET['name'] ?? ''));
function e($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); }
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title><?= e($title) ?></title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="card">
    <p class="badge">PHP <?= e(PHP_VERSION) ?></p>
    <h1><?= $name !== '' ? '你好，' . e($name) . '！' : e($title) ?></h1>
    <p class="lead">这个页面是在服务器端由 PHP 渲染出来的。打开左侧的 <code>index.php</code> 开始修改吧。</p>

    <ul class="facts">
      <li><span>当前时间</span><strong><?= e($now) ?></strong></li>
      <li><span>请求方法</span><strong><?= e($_SERVER['REQUEST_METHOD']) ?></strong></li>
      <li><span>请求路径</span><strong><?= e($_SERVER['REQUEST_URI']) ?></strong></li>
    </ul>

    <p class="tip">试试在地址后加查询参数：<a href="index.php?name=WebNeo">index.php?name=WebNeo</a></p>
  </main>
</body>
</html>
`;

const phpBlankCss = `:root {
  --ink: #1f1c2e;
  --muted: #6b6880;
  --accent: #5b57c7;
  --line: rgba(31, 28, 46, 0.1);
}

* { box-sizing: border-box; }

body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 28px 18px;
  font-family: -apple-system, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
  background: linear-gradient(160deg, #f3f1ff 0%, #eef7ff 55%, #f2fbf7 100%);
  color: var(--ink);
}

.card {
  width: 100%;
  max-width: 520px;
  padding: 28px 24px;
  border-radius: 26px;
  background: #fff;
  box-shadow: 0 22px 60px rgba(52, 44, 120, 0.14);
}

.badge {
  display: inline-block;
  margin: 0 0 12px;
  padding: 5px 12px;
  border-radius: 999px;
  background: #eceaff;
  color: var(--accent);
  font-size: 12.5px;
  font-weight: 700;
}

h1 { margin: 0 0 10px; font-size: 27px; letter-spacing: -0.02em; }
.lead { margin: 0 0 20px; color: var(--muted); font-size: 15px; line-height: 1.7; }

code {
  padding: 2px 6px;
  border-radius: 6px;
  background: #f1f0f8;
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-size: 0.9em;
}

.facts {
  list-style: none;
  margin: 0 0 18px;
  padding: 0;
  display: grid;
  gap: 8px;
}

.facts li {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 14px;
  background: #f8f7fd;
  border: 1px solid var(--line);
  font-size: 14px;
}

.facts span { color: var(--muted); }
.facts strong { font-weight: 600; text-align: right; word-break: break-all; }

.tip { margin: 0; font-size: 13.5px; color: var(--muted); }
.tip a { color: var(--accent); font-weight: 600; text-decoration: none; }
`;

const phpFormPhp = `<?php
// WebNeo · 表单提交与服务器端验证
// 校验全部在 PHP 端完成（前端 required 只是体验优化，不能替代服务端校验）。
function e($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); }
// 内置运行时没有 mbstring，用正则按 Unicode 字符数计数
function chars_len($s) { return preg_match_all('/./us', (string)$s, $m); }

$topics = ['咨询', '建议', '反馈'];
$errors = [];
$sent = false;
$old = ['name' => '', 'email' => '', 'topic' => '咨询', 'message' => ''];

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
  foreach ($old as $key => $_) {
    $old[$key] = trim((string)($_POST[$key] ?? ''));
  }

  // 1. 姓名：必填 + 长度
  if ($old['name'] === '') {
    $errors['name'] = '请填写姓名';
  } elseif (chars_len($old['name']) < 2 || chars_len($old['name']) > 20) {
    $errors['name'] = '姓名长度需在 2 ~ 20 个字符之间';
  }

  // 2. 邮箱：用 filter_var 检查格式
  if ($old['email'] === '') {
    $errors['email'] = '请填写邮箱';
  } elseif (!filter_var($old['email'], FILTER_VALIDATE_EMAIL)) {
    $errors['email'] = '邮箱格式不正确';
  }

  // 3. 主题：只接受白名单里的值
  if (!in_array($old['topic'], $topics, true)) {
    $errors['topic'] = '请选择有效的主题';
  }

  // 4. 留言：必填 + 长度区间
  $len = chars_len($old['message']);
  if ($old['message'] === '') {
    $errors['message'] = '请填写留言内容';
  } elseif ($len < 10 || $len > 500) {
    $errors['message'] = '留言内容需在 10 ~ 500 个字符之间（当前 ' . $len . ' 个）';
  }

  if (!$errors) {
    $sent = true;
  }
}
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>表单提交与服务器端验证</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="card">
    <?php if ($sent): ?>
      <div class="success">
        <div class="ok-mark">✓</div>
        <h1>提交成功</h1>
        <p class="sub">以下内容已通过服务端校验（输出前均做了 HTML 转义）：</p>
        <dl class="summary">
          <dt>姓名</dt><dd><?= e($old['name']) ?></dd>
          <dt>邮箱</dt><dd><?= e($old['email']) ?></dd>
          <dt>主题</dt><dd><?= e($old['topic']) ?></dd>
          <dt>留言</dt><dd><?= nl2br(e($old['message'])) ?></dd>
        </dl>
        <a class="btn" href="index.php">再填一份</a>
      </div>
    <?php else: ?>
      <header class="head">
        <p class="tag">POST → index.php</p>
        <h1>给我们留言</h1>
        <p class="sub">填写后提交，所有字段都会在 PHP 端重新校验一遍。</p>
      </header>

      <?php if ($errors): ?>
        <div class="alert" role="alert">表单有 <?= count($errors) ?> 处需要修改，请检查标红的字段。</div>
      <?php endif; ?>

      <form method="post" action="index.php" novalidate>
        <label class="field <?= isset($errors['name']) ? 'has-error' : '' ?>">
          <span>姓名</span>
          <input type="text" name="name" value="<?= e($old['name']) ?>" placeholder="2 ~ 20 个字符" maxlength="60">
          <?php if (isset($errors['name'])): ?><em class="err"><?= e($errors['name']) ?></em><?php endif; ?>
        </label>

        <label class="field <?= isset($errors['email']) ? 'has-error' : '' ?>">
          <span>邮箱</span>
          <input type="text" name="email" value="<?= e($old['email']) ?>" placeholder="you@example.com" maxlength="120">
          <?php if (isset($errors['email'])): ?><em class="err"><?= e($errors['email']) ?></em><?php endif; ?>
        </label>

        <label class="field <?= isset($errors['topic']) ? 'has-error' : '' ?>">
          <span>主题</span>
          <select name="topic">
            <?php foreach ($topics as $t): ?>
              <option value="<?= e($t) ?>" <?= $old['topic'] === $t ? 'selected' : '' ?>><?= e($t) ?></option>
            <?php endforeach; ?>
          </select>
          <?php if (isset($errors['topic'])): ?><em class="err"><?= e($errors['topic']) ?></em><?php endif; ?>
        </label>

        <label class="field <?= isset($errors['message']) ? 'has-error' : '' ?>">
          <span>留言内容</span>
          <textarea name="message" rows="5" placeholder="10 ~ 500 个字符"></textarea>
          <?php if (isset($errors['message'])): ?><em class="err"><?= e($errors['message']) ?></em><?php endif; ?>
        </label>

        <button class="btn" type="submit">提交表单</button>
      </form>
    <?php endif; ?>
  </main>
</body>
</html>
`;

const phpFormCss = `:root {
  --ink: #1c2333;
  --muted: #5c6879;
  --accent: #3b6ef5;
  --accent-soft: #e8efff;
  --danger: #d93025;
  --line: #dfe4ee;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  min-height: 100vh;
  padding: 28px 16px 48px;
  font-family: -apple-system, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
  background: linear-gradient(180deg, #eef3ff 0%, #f7f9ff 40%, #ffffff 100%);
  color: var(--ink);
}

.card {
  width: 100%;
  max-width: 520px;
  margin: 0 auto;
  padding: 26px 22px;
  border-radius: 26px;
  background: #fff;
  box-shadow: 0 22px 60px rgba(37, 60, 120, 0.12);
}

.tag {
  display: inline-block;
  margin: 0 0 10px;
  padding: 5px 12px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

h1 { margin: 0 0 8px; font-size: 26px; letter-spacing: -0.02em; }
.sub { margin: 0 0 20px; color: var(--muted); font-size: 14.5px; line-height: 1.65; }

.alert {
  margin: 0 0 16px;
  padding: 12px 14px;
  border-radius: 14px;
  background: #fdecea;
  color: #a50e0e;
  font-size: 13.5px;
  line-height: 1.5;
}

form { display: grid; gap: 16px; }

.field { display: grid; gap: 7px; }
.field > span { font-size: 13px; font-weight: 700; color: #3d4557; }

.field input,
.field select,
.field textarea {
  width: 100%;
  padding: 12px 14px;
  border: 1.5px solid var(--line);
  border-radius: 14px;
  background: #fbfcff;
  color: var(--ink);
  font-family: inherit;
  font-size: 15px;
  outline: none;
  transition: border-color 0.18s, box-shadow 0.18s;
}

.field textarea { resize: vertical; min-height: 110px; line-height: 1.6; }
.field input:focus,
.field select:focus,
.field textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 4px var(--accent-soft); }

.field.has-error input,
.field.has-error select,
.field.has-error textarea { border-color: var(--danger); background: #fff8f7; }
.err { color: var(--danger); font-size: 12.5px; font-style: normal; line-height: 1.4; }

.btn {
  display: inline-block;
  width: 100%;
  padding: 13px 18px;
  border: 0;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-family: inherit;
  font-size: 15px;
  font-weight: 700;
  text-align: center;
  text-decoration: none;
  cursor: pointer;
  transition: transform 0.14s, filter 0.14s;
}
.btn:hover { filter: brightness(1.06); }
.btn:active { transform: scale(0.98); }

/* success */
.success { text-align: center; }
.ok-mark {
  width: 62px; height: 62px;
  margin: 0 auto 14px;
  display: grid; place-items: center;
  border-radius: 50%;
  background: #e6f7ef;
  color: #12a36c;
  font-size: 30px;
  font-weight: 800;
}
.summary {
  margin: 0 0 22px;
  padding: 4px 16px;
  border-radius: 16px;
  background: #f7f9ff;
  border: 1px solid var(--line);
  text-align: left;
  display: grid;
  grid-template-columns: 64px 1fr;
  gap: 10px 12px;
  align-items: start;
}
.summary dt { color: var(--muted); font-size: 13px; padding-top: 12px; }
.summary dd { margin: 0; padding-top: 12px; font-size: 14.5px; word-break: break-word; line-height: 1.6; }
.summary dt:last-of-type, .summary dd:last-of-type { padding-bottom: 12px; }
`;

const phpPdoPhp = `<?php
// WebNeo · PDO 预处理语句实现简易用户管理
//
// 后端说明：WebNeo 内置的 PHP 8.4 运行时只带 PDO 的 pgsql 驱动，它连接的是内置的
// PGlite（运行在 WebNeo 里的 PostgreSQL）。DSN 写法：
//   pgsql:idb://库名   → 数据保存在 IndexedDB，关闭应用后再打开仍在
//   pgsql:memory://    → 只保存在内存，刷新后清空
// 所以下面的 SQL 是 PostgreSQL 语法（SERIAL / ILIKE / ON CONFLICT 等）。

function e($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); }
function first_char($s) { return preg_match('/./us', (string)$s, $m) ? strtoupper($m[0]) : '?'; }

$__pdo = null;
function db() {
  global $__pdo;
  if ($__pdo === null) {
    $pdo = new PDO('pgsql:idb://__WEBNEO_DB__');
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
    $pdo->exec("CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL DEFAULT 'member',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )");
    $__pdo = $pdo;
  }
  return $__pdo;
}
function db_release() {
  global $__pdo;
  $__pdo = null;
}

$flash = '';
$error = '';

// ---------- 写入：全部使用预处理语句 + 参数绑定 ----------
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
  $action = (string)($_POST['action'] ?? '');
  try {
    if ($action === 'add') {
      $name = trim((string)($_POST['name'] ?? ''));
      $email = trim((string)($_POST['email'] ?? ''));
      $role = ($_POST['role'] ?? 'member') === 'admin' ? 'admin' : 'member';
      if ($name === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
        $error = '请填写正确的姓名和邮箱地址';
      } else {
        $stmt = db()->prepare('INSERT INTO users (name, email, role) VALUES (?, ?, ?)');
        $stmt->execute([$name, $email, $role]);
        $stmt = null;
        $flash = '已添加用户：' . $name;
      }
    } elseif ($action === 'delete') {
      $id = (int)($_POST['id'] ?? 0);
      $stmt = db()->prepare('DELETE FROM users WHERE id = ?');
      $stmt->execute([$id]);
      $stmt = null;
      $flash = '已删除用户 #' . $id;
    }
  } catch (Throwable $ex) {
    $msg = $ex->getMessage();
    $error = str_contains($msg, 'duplicate key') ? '该邮箱已经存在（email 唯一约束）' : '数据库错误：' . $msg;
  }
}

// ---------- 查询：预处理 + 模糊搜索 ----------
$q = trim((string)($_GET['q'] ?? ''));
if ($q !== '') {
  $stmt = db()->prepare('SELECT id, name, email, role, created_at FROM users WHERE name ILIKE ? OR email ILIKE ? ORDER BY id DESC');
  $like = '%' . $q . '%';
  $stmt->execute([$like, $like]);
} else {
  $stmt = db()->query('SELECT id, name, email, role, created_at FROM users ORDER BY id DESC');
}
$users = $stmt->fetchAll();
$stmt = null;
$countStmt = db()->prepare('SELECT COUNT(*) AS n FROM users WHERE role = ?');
$countStmt->execute(['admin']);
$adminCount = (int)($countStmt->fetch()['n'] ?? 0);
$countStmt = null;
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>PDO 简易用户管理</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="page">
    <header class="head">
      <p class="tag">PDO · 预处理语句</p>
      <h1>简易用户管理</h1>
      <p class="sub">所有 SQL 都通过 <code>PDO::prepare()</code> 执行，数据保存在 WebNeo 本地数据库（IndexedDB）。</p>
    </header>

    <?php if ($flash !== ''): ?><div class="flash ok"><?= e($flash) ?></div><?php endif; ?>
    <?php if ($error !== ''): ?><div class="flash bad"><?= e($error) ?></div><?php endif; ?>

    <section class="panel">
      <h2>新增用户</h2>
      <form method="post" action="index.php" class="add-form">
        <input type="hidden" name="action" value="add">
        <div class="row">
          <label>姓名<input type="text" name="name" placeholder="例如：张三" maxlength="40" required></label>
          <label>邮箱<input type="email" name="email" placeholder="zhangsan@example.com" maxlength="120" required></label>
        </div>
        <div class="row">
          <label>角色
            <select name="role">
              <option value="member">普通成员</option>
              <option value="admin">管理员</option>
            </select>
          </label>
          <button class="btn primary" type="submit">添加用户</button>
        </div>
      </form>
    </section>

    <section class="panel">
      <div class="list-head">
        <h2>用户列表 <small>共 <?= count($users) ?> 人 · 管理员 <?= $adminCount ?> 人</small></h2>
      </div>
      <form method="get" action="index.php" class="search-form">
        <input type="search" name="q" value="<?= e($q) ?>" placeholder="按姓名或邮箱搜索（预处理模糊查询）">
        <button class="btn" type="submit">搜索</button>
        <?php if ($q !== ''): ?><a class="btn ghost" href="index.php">清除</a><?php endif; ?>
      </form>

      <?php if (!$users): ?>
        <p class="empty"><?= $q !== '' ? '没有匹配「' . e($q) . '」的用户' : '还没有用户，先在上面添加一个吧' ?></p>
      <?php else: ?>
        <ul class="users">
          <?php foreach ($users as $u): ?>
            <li>
              <span class="avatar"><?= e(first_char($u['name'])) ?></span>
              <span class="info">
                <strong><?= e($u['name']) ?> <i class="role <?= $u['role'] === 'admin' ? 'admin' : '' ?>"><?= $u['role'] === 'admin' ? '管理员' : '成员' ?></i></strong>
                <small><?= e($u['email']) ?> · #<?= (int)$u['id'] ?> · <?= e(substr((string)$u['created_at'], 0, 19)) ?></small>
              </span>
              <form method="post" action="index.php" class="del-form">
                <input type="hidden" name="action" value="delete">
                <input type="hidden" name="id" value="<?= (int)$u['id'] ?>">
                <button class="btn danger" type="submit">删除</button>
              </form>
            </li>
          <?php endforeach; ?>
        </ul>
      <?php endif; ?>
    </section>
  </main>
  <?php db_release(); ?>
</body>
</html>
`;

const phpPdoCss = `:root {
  --ink: #1b1b2f;
  --muted: #6b6c85;
  --accent: #5946d2;
  --accent-soft: #ece8ff;
  --ok: #0f8a5f;
  --bad: #c62828;
  --line: rgba(27, 27, 47, 0.1);
}

* { box-sizing: border-box; }

body {
  margin: 0;
  padding: 26px 14px 48px;
  font-family: -apple-system, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
  background: linear-gradient(180deg, #f1efff 0%, #f8f8ff 42%, #ffffff 100%);
  color: var(--ink);
}

.page { max-width: 640px; margin: 0 auto; }

.head { padding: 0 6px; }
.tag {
  display: inline-block;
  margin: 0 0 10px;
  padding: 5px 12px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12px;
  font-weight: 700;
}
h1 { margin: 0 0 6px; font-size: 25px; letter-spacing: -0.02em; }
.sub { margin: 0 0 16px; color: var(--muted); font-size: 13.5px; line-height: 1.65; }
code {
  padding: 2px 6px;
  border-radius: 6px;
  background: #f0eff9;
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-size: 0.9em;
}

.flash {
  margin: 0 0 12px;
  padding: 11px 14px;
  border-radius: 14px;
  font-size: 13.5px;
  line-height: 1.5;
}
.flash.ok { background: #e7f7ef; color: #0b6b49; }
.flash.bad { background: #fdecea; color: #a50e0e; }

.panel {
  margin-bottom: 14px;
  padding: 18px 16px;
  border-radius: 22px;
  background: #fff;
  border: 1px solid var(--line);
  box-shadow: 0 14px 40px rgba(48, 38, 120, 0.08);
}

h2 { margin: 0 0 12px; font-size: 16px; }
h2 small { display: block; margin-top: 3px; font-weight: 500; font-size: 12px; color: var(--muted); }

.row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 10px; align-items: end; }
@media (max-width: 440px) { .row { grid-template-columns: 1fr; } }

label { display: grid; gap: 6px; font-size: 12.5px; font-weight: 700; color: #3e3e5c; }

input, select {
  width: 100%;
  padding: 11px 12px;
  border: 1.5px solid #d9d7ec;
  border-radius: 13px;
  background: #fbfaff;
  color: var(--ink);
  font-family: inherit;
  font-size: 14.5px;
  outline: none;
}
input:focus, select:focus { border-color: var(--accent); box-shadow: 0 0 0 4px var(--accent-soft); }

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 11px 16px;
  border: 1.5px solid #d9d7ec;
  border-radius: 13px;
  background: #fff;
  color: var(--ink);
  font-family: inherit;
  font-size: 14px;
  font-weight: 700;
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
}
.btn.primary { border-color: transparent; background: var(--accent); color: #fff; }
.btn.ghost { border-color: transparent; background: transparent; color: var(--accent); }
.btn.danger { padding: 7px 12px; border-color: #f3c9c9; background: #fff6f6; color: var(--bad); font-size: 12.5px; }
.btn:active { transform: scale(0.97); }

.search-form { display: flex; gap: 8px; margin-bottom: 14px; }
.search-form input { flex: 1; min-width: 0; }

.empty { margin: 6px 0 4px; text-align: center; color: var(--muted); font-size: 13.5px; padding: 18px 0; }

.users { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.users li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 12px;
  border-radius: 16px;
  background: #faf9ff;
  border: 1px solid var(--line);
}
.avatar {
  width: 38px; height: 38px;
  flex: none;
  display: grid; place-items: center;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 800;
  font-size: 15px;
}
.info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.info strong { font-size: 14.5px; display: flex; align-items: center; gap: 6px; }
.info small { font-size: 12px; color: var(--muted); word-break: break-all; }
.role {
  padding: 1px 7px;
  border-radius: 999px;
  background: #eceef5;
  color: #555b73;
  font-size: 11px;
  font-style: normal;
  font-weight: 700;
}
.role.admin { background: var(--accent-soft); color: var(--accent); }
.del-form { flex: none; }
`;

const phpAuthIndex = `<?php
// WebNeo · 会话登录与受保护页面
// 演示账号：admin　密码：webneo123
// 登录状态保存在 PHP 会话（$_SESSION）里，会话 ID 通过 PHPSESSID cookie 在请求之间保持。
session_start();

function e($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); }
function first_char($s) { return preg_match('/./us', (string)$s, $m) ? strtoupper($m[0]) : '?'; }

define('DEMO_USER', 'admin');
define('DEMO_HASH', '$2y$12$aJ78n6jxpkgcu7QDnwf/0O6CZkO0NMD9KnHZ//EKDljxeSEhjUX/K');

// ---------- 退出登录 ----------
if (($_GET['logout'] ?? '') === '1') {
  $_SESSION = [];
  session_destroy();
  session_start();
  $_SESSION['flash'] = '你已安全退出登录';
}

// ---------- 处理登录表单 ----------
$error = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
  $username = trim((string)($_POST['username'] ?? ''));
  $password = (string)($_POST['password'] ?? '');
  if ($username === '' || $password === '') {
    $error = '请输入用户名和密码';
  } elseif ($username === DEMO_USER && password_verify($password, DEMO_HASH)) {
    session_regenerate_id(true);
    $_SESSION['user'] = $username;
    $_SESSION['login_at'] = date('Y-m-d H:i:s');
  } else {
    $error = '用户名或密码不正确（演示账号 admin / webneo123）';
  }
}

$loggedIn = !empty($_SESSION['user']);
$flash = (string)($_SESSION['flash'] ?? '');
unset($_SESSION['flash']);
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title><?= $loggedIn ? '已登录' : '登录' ?> · WebNeo 会话示例</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="card">
    <?php if ($flash !== ''): ?><div class="flash"><?= e($flash) ?></div><?php endif; ?>

    <?php if ($loggedIn): ?>
      <div class="hero">
        <div class="avatar"><?= e(first_char($_SESSION['user'])) ?></div>
        <h1>欢迎回来，<?= e($_SESSION['user']) ?></h1>
        <p class="sub">登录时间：<?= e($_SESSION['login_at'] ?? '-') ?></p>
      </div>

      <div class="actions">
        <a class="btn primary" href="dashboard.php">进入受保护页面 →</a>
        <a class="btn ghost" href="index.php?logout=1">退出登录</a>
      </div>

      <div class="note">
        <strong>它是怎么工作的？</strong>
        <ul>
          <li>登录成功后，用户名写入服务端 <code>$_SESSION</code>，并由 <code>session_regenerate_id()</code> 换发新的会话 ID。</li>
          <li>每次请求都会带上 <code>PHPSESSID</code> cookie，所以刷新或跳转后仍然是登录状态。</li>
          <li><code>dashboard.php</code> 在输出任何内容前先检查 <code>$_SESSION</code>，未登录会被拒绝访问。</li>
        </ul>
      </div>
    <?php else: ?>
      <header class="hero">
        <p class="tag">PHP Session</p>
        <h1>登录演示</h1>
        <p class="sub">演示账号 <code>admin</code>，密码 <code>webneo123</code>。登录后可访问受保护的 <code>dashboard.php</code>。</p>
      </header>

      <?php if ($error !== ''): ?><div class="flash bad"><?= e($error) ?></div><?php endif; ?>

      <form method="post" action="index.php" class="login-form">
        <label>
          <span>用户名</span>
          <input type="text" name="username" autocomplete="username" placeholder="admin" required>
        </label>
        <label>
          <span>密码</span>
          <input type="password" name="password" autocomplete="current-password" placeholder="webneo123" required>
        </label>
        <button class="btn primary" type="submit">登录</button>
      </form>

      <div class="note">
        <strong>提示</strong>
        <p>退出登录后再次访问 <a href="dashboard.php">dashboard.php</a>，可以看到受保护页面如何拦截未登录用户。</p>
      </div>
    <?php endif; ?>
  </main>
</body>
</html>
`;

const phpAuthDashboard = `<?php
// 受保护页面：没有登录会话就直接拒绝，不渲染任何受保护内容。
session_start();

function e($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); }

if (empty($_SESSION['user'])) {
  ?>
  <!DOCTYPE html>
  <html lang="zh-CN">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>403 · 需要登录</title>
    <link rel="stylesheet" href="styles.css">
  </head>
  <body>
    <main class="card denied">
      <div class="big-code">403</div>
      <h1>需要登录才能访问</h1>
      <p class="sub">这个页面受会话保护：当前请求里没有有效的登录会话，所以内容不会显示。</p>
      <a class="btn primary" href="index.php">去登录</a>
    </main>
  </body>
  </html>
  <?php
  return;
}
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>受保护页面 · WebNeo 会话示例</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="card">
    <header class="hero">
      <p class="tag">已通过会话校验</p>
      <h1>受保护的控制台</h1>
      <p class="sub">只有登录用户才能看到这里的内容。</p>
    </header>

    <ul class="facts">
      <li><span>当前用户</span><strong><?= e($_SESSION['user']) ?></strong></li>
      <li><span>登录时间</span><strong><?= e($_SESSION['login_at'] ?? '-') ?></strong></li>
      <li><span>会话 ID</span><strong><?= e(session_id()) ?></strong></li>
    </ul>

    <div class="actions">
      <a class="btn primary" href="index.php">返回首页</a>
      <a class="btn ghost" href="index.php?logout=1">退出登录</a>
    </div>
  </main>
</body>
</html>
`;

const phpAuthCss = `:root {
  --ink: #1c1b2e;
  --muted: #6a6884;
  --accent: #6d3bd4;
  --accent-soft: #eee6ff;
  --ok: #0f8a5f;
  --bad: #c62828;
  --line: rgba(28, 27, 46, 0.1);
}

* { box-sizing: border-box; }

body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 26px 16px;
  font-family: -apple-system, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
  background: radial-gradient(520px 300px at 85% 0%, #ece3ff, transparent), linear-gradient(160deg, #f6f2ff, #f2f8ff);
  color: var(--ink);
}

.card {
  width: 100%;
  max-width: 480px;
  padding: 28px 24px;
  border-radius: 28px;
  background: #fff;
  box-shadow: 0 24px 60px rgba(60, 36, 130, 0.16);
}

.hero { text-align: center; }
.tag {
  display: inline-block;
  margin: 0 0 10px;
  padding: 5px 12px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12px;
  font-weight: 700;
}
h1 { margin: 0 0 8px; font-size: 25px; letter-spacing: -0.02em; }
.sub { margin: 0 auto 20px; max-width: 340px; color: var(--muted); font-size: 14px; line-height: 1.65; }
.avatar {
  width: 66px; height: 66px;
  margin: 0 auto 12px;
  display: grid; place-items: center;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 28px;
  font-weight: 800;
}

code {
  padding: 2px 6px;
  border-radius: 6px;
  background: #f3f0fb;
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-size: 0.9em;
}

.flash {
  margin: 0 0 14px;
  padding: 11px 14px;
  border-radius: 14px;
  background: #e7f7ef;
  color: #0b6b49;
  font-size: 13.5px;
  text-align: center;
}
.flash.bad { background: #fdecea; color: #a50e0e; text-align: left; }

.login-form { display: grid; gap: 14px; margin-bottom: 18px; }
.login-form label { display: grid; gap: 7px; font-size: 13px; font-weight: 700; color: #454263; }
.login-form input {
  width: 100%;
  padding: 12px 14px;
  border: 1.5px solid #ded9f0;
  border-radius: 14px;
  background: #fbfaff;
  color: var(--ink);
  font-family: inherit;
  font-size: 15px;
  outline: none;
}
.login-form input:focus { border-color: var(--accent); box-shadow: 0 0 0 4px var(--accent-soft); }

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 12px 18px;
  border: 1.5px solid #ded9f0;
  border-radius: 999px;
  background: #fff;
  color: var(--ink);
  font-family: inherit;
  font-size: 14.5px;
  font-weight: 700;
  text-decoration: none;
  cursor: pointer;
}
.btn.primary { border-color: transparent; background: var(--accent); color: #fff; }
.btn.ghost { border-color: transparent; background: transparent; color: var(--accent); }
.btn:active { transform: scale(0.97); }
.login-form .btn { width: 100%; margin-top: 2px; }

.actions { display: grid; gap: 8px; margin: 4px 0 14px; }

.note {
  padding: 14px 16px;
  border-radius: 16px;
  background: #f8f6fe;
  border: 1px solid var(--line);
  font-size: 13px;
  line-height: 1.65;
  color: #4c4a63;
}
.note strong { display: block; margin-bottom: 4px; color: var(--ink); font-size: 13.5px; }
.note ul { margin: 0; padding-left: 18px; }
.note p { margin: 0; }
.note a { color: var(--accent); font-weight: 700; text-decoration: none; }

.facts {
  list-style: none;
  margin: 0 0 18px;
  padding: 0;
  display: grid;
  gap: 8px;
}
.facts li {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 14px;
  background: #f8f6fe;
  border: 1px solid var(--line);
  font-size: 13.5px;
}
.facts span { color: var(--muted); flex: none; }
.facts strong { text-align: right; word-break: break-all; font-weight: 600; }

.denied { text-align: center; }
.big-code {
  font-size: 54px;
  font-weight: 900;
  line-height: 1;
  margin-bottom: 10px;
  color: var(--accent);
  letter-spacing: -0.04em;
}
.denied .btn { margin-top: 2px; }
`;

export const PHP_TEMPLATES = [
  {
    id: 'php-blank', category: 'php', entry: 'index.php',
    name: 'PHP 空白文件', icon: 'php', accent: 'linear-gradient(135deg,#4f5b93,#8e9ac9)',
    desc: '一个最小的 index.php：输出标题、时间与请求信息。',
    files: { 'index.php': phpBlankPhp, 'styles.css': phpBlankCss },
  },
  {
    id: 'php-form', category: 'php', entry: 'index.php',
    name: '表单提交与服务器端验证', icon: 'edit_note', accent: 'linear-gradient(135deg,#2563eb,#38bdf8)',
    desc: 'POST 提交 + 服务端校验（必填、长度、邮箱格式、白名单）+ 回显与转义。',
    files: { 'index.php': phpFormPhp, 'styles.css': phpFormCss },
  },
  {
    id: 'php-pdo-users', category: 'php', entry: 'index.php',
    name: 'PDO 简易用户管理', icon: 'inventory_2', accent: 'linear-gradient(135deg,#5946d2,#9f7aea)',
    desc: 'PDO 预处理语句完成新增、删除、搜索用户，数据存本地 IndexedDB。',
    files: { 'index.php': phpPdoPhp, 'styles.css': phpPdoCss },
  },
  {
    id: 'php-auth', category: 'php', entry: 'index.php',
    name: '会话登录与受保护页面', icon: 'lock', accent: 'linear-gradient(135deg,#6d3bd4,#c05bff)',
    desc: 'session 登录、退出与受保护页面 dashboard.php 的访问拦截。',
    files: { 'index.php': phpAuthIndex, 'dashboard.php': phpAuthDashboard, 'styles.css': phpAuthCss },
  },
];
