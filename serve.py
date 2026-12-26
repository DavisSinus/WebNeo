#!/usr/bin/env python3
"""WebNeo 本地开发服务器
用法：
  python3 serve.py            # 默认 http://localhost:5173
  python3 serve.py 8080       # 指定端口
特点：补齐 .webmanifest / .js 的 MIME、禁用缓存（开发时改代码立即生效）、监听 0.0.0.0 方便同一 Wi-Fi 下的手机访问。
站点根目录：app/src/main/assets/www（与 APK 内置页面一致）
"""
import http.server
import os
import socket
import socketserver
import sys
import mimetypes

mimetypes.add_type('application/manifest+json', '.webmanifest')
mimetypes.add_type('text/javascript', '.js')
mimetypes.add_type('text/javascript', '.mjs')
mimetypes.add_type('image/svg+xml', '.svg')
mimetypes.add_type('application/json', '.json')
mimetypes.add_type('application/vnd.android.package-archive', '.apk')

ROOT = os.path.dirname(os.path.abspath(__file__))
# WebNeo 现在是原生 Android 工程：前端 IDE 核心位于 app/src/main/assets/www，
# 本地开发服务器直接把它当作站点根目录。
WEB_ROOT = os.path.join(ROOT, 'app', 'src', 'main', 'assets', 'www')
os.chdir(WEB_ROOT if os.path.isdir(WEB_ROOT) else ROOT)

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 5173


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.js': 'text/javascript',
        '.apk': 'application/vnd.android.package-archive',
        '.mjs': 'text/javascript',
        '.webmanifest': 'application/manifest+json',
        '.svg': 'image/svg+xml',
        '.html': 'text/html; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
    }

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
        # 跨源隔离：内置 PHP 8.4 运行时（php-wasm）需要 SharedArrayBuffer；credentialless 不拦截预览里的外链资源
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'credentialless')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        super().end_headers()

    def log_message(self, fmt, *args):  # 安静一点，只显示错误
        if args and str(args[1]).startswith(('4', '5')):
            sys.stderr.write('[WebNeo] ' + (fmt % args) + '\n')


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('10.255.255.255', 1))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return None


if __name__ == '__main__':
    with Server(('0.0.0.0', PORT), Handler) as httpd:
        print('WebNeo 开发服务器已启动：')
        print(f'  本机访问：  http://localhost:{PORT}/')
        ip = lan_ip()
        if ip:
            print(f'  手机访问：  http://{ip}:{PORT}/   （需与电脑在同一局域网；安装 PWA / 离线缓存需要 HTTPS 或 localhost）')
        print('按 Ctrl+C 停止')
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print('\n已停止')