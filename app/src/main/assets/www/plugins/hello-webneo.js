// WebNeo 示例插件：项目统计 + 一键给当前页面加“页脚版权”
// 安装方式：插件页 → 从 .js 文件安装插件（或复制代码到「编写插件」里）
WebNeo.plugin({
  id: 'hello-webneo',
  name: '项目统计',
  version: '1.0.0',
  author: 'WebNeo',
  icon: 'analytics',
  permissions: ['commands', 'hooks', 'ai', 'ui', 'project:read', 'editor:read', 'editor:write'],   // 沙箱权限声明（见 docs/PLUGIN_API.md）
  description: '统计项目内每个 HTML / CSS / JS 文件的行数与字符数，并提供一个插入页脚的示例命令。',
  activate: function (ctx) {
    var esc = function (s) {
      return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    };

    // 1) 注册命令：项目统计（会出现在命令面板）
    ctx.commands.register({
      id: 'stats',
      title: '项目统计：查看各文件行数与字符数',
      icon: 'analytics',
      run: function () {
        var files = ctx.project.list();
        var rows = files.map(function (path) {
          var text = ctx.project.read(path) || '';
          var lines = text ? text.split(/\r?\n/).length : 0;
          return { path: path, lines: lines, chars: text.length };
        }).sort(function (a, b) { return b.chars - a.chars; });
        var total = rows.reduce(function (n, r) { return n + r.chars; }, 0);
        var body = '<p class="docs-p">共 <b>' + rows.length + '</b> 个文件，合计 <b>' + total + '</b> 个字符。</p>' +
          '<div class="chk-list">' + rows.map(function (r) {
            return '<div class="chk-row"><span class="chk-ic ok">' + ctx.ui.icon('description') + '</span>' +
              '<div><div class="chk-title">' + esc(r.path) + '</div>' +
              '<div class="chk-tip">' + r.lines + ' 行 · ' + r.chars + ' 字符</div></div></div>';
          }).join('') + '</div>';
        ctx.ui.showPanel({ title: '项目统计', subtitle: '由插件 hello-webneo 提供', content: body });
      }
    });

    // 2) 工具栏按钮：给当前 HTML 文件插入一行页脚
    ctx.toolbar.add({
      id: 'footer',
      icon: 'code',
      title: '插入页脚版权',
      label: '页脚',
      run: function () {
        var path = ctx.editor.activeFile();
        if (!path || !/\.html?$/i.test(path)) {
          ctx.ui.toast('请先在「代码」页打开一个 HTML 文件', { type: 'error' });
          return;
        }
        var year = new Date().getFullYear();
        ctx.editor.insertHtml(
          '<footer style="padding:24px;text-align:center;font-size:13px;opacity:.7">© ' + year + ' · 由 WebNeo 插件生成</footer>',
          { at: 'smart' }
        );
        ctx.ui.toast('已插入页脚', { type: 'success' });
      }
    });

    // 3) 生命周期钩子示例：打包前记录一次日志
    ctx.hooks.on('package', function (payload) {
      ctx.log('即将打包项目：', payload.project && payload.project.name);
    });
  }
});