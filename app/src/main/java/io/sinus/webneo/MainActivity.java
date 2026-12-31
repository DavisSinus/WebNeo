package io.sinus.webneo;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.DownloadListener;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import io.sinus.webneo.bridge.NativeBridge;
import io.sinus.webneo.fs.StorageRoots;
import io.sinus.webneo.shell.WebNeoShell;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * WebNeo — native Android host shell.
 *
 * The IDE core (editor, preview, plugin system, AI tools, LSP) keeps running as a bundled local
 * web app in assets/www, served from the virtual https origin https://webneo.local so that ES
 * modules / service worker / WebCrypto work in a secure context. Everything that used to lean on
 * browser storage or browser capabilities (IndexedDB, localStorage secrets, downloads, installs)
 * is now routed through the native host shell ({@link WebNeoShell}) over one JS bridge object,
 * window.WebNeoHost:
 *
 *   - file system      filesDir/workspace (sandboxed)           fs.*
 *   - project store    /sdcard/WebNeo/Projects/<project folder>/…  (app fallback when no storage access)
 *   - kv store         filesDir/store/{plugins,kv}
 *   - settings         filesDir/settings.json
 *   - secret vault     Android Keystore (AES-256-GCM)           crypto.*
 *   - process runtime  /system/bin/sh exec/spawn/kill           proc.*
 *   - terminal         pipe-driven interactive sh               term.*
 *   - port forwarding  127.0.0.1 TCP + /__port/<p>/ HTTP proxy  port.*
 *   - permissions      notifications / install unknown apps     perm.*
 *   - lifecycle        start/resume/pause/stop/destroy events   lifecycle.*
 */
public class MainActivity extends Activity {
    private static final String ASSET_ROOT = "www";
    private static final String ORIGIN_HOST = "webneo.local";
    private static final String START_URL = "https://webneo.local/index.html";
    private static final String PORT_PROXY_PREFIX = "/__port/";
    private static final Pattern PORT_HOST_PATTERN = Pattern.compile("^p(\\d{1,5})\\.webneo\\.local$", Pattern.CASE_INSENSITIVE);
    private static final int REQ_FILE_CHOOSER = 4321;
    private static final int REQ_STORAGE = 4322;

    /** Content-Security-Policy served with every HTML asset (authoritative; mirrors the <meta> in index.html). */
    private static final String CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: https: http:; "
            + "style-src 'self' 'unsafe-inline' https: http:; img-src 'self' data: blob: https: http:; "
            + "font-src 'self' data: blob: https: http:; media-src 'self' data: blob: https: http:; "
            + "connect-src 'self' https: http: ws: wss: blob: data:; frame-src 'self' blob: data: https: http:; "
            + "worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self' https: http:; frame-ancestors 'none'";

    /** Per-launch random token that gates the whole native bridge. Handed to the page via the URL
     *  fragment and stripped from the address immediately, so sandboxed preview / plugin frames
     *  (opaque origins) can never read it or complete the handshake. */
    private final String bridgeToken = newBridgeToken();

    private static String newBridgeToken() {
        byte[] buf = new byte[16];
        new SecureRandom().nextBytes(buf);
        StringBuilder sb = new StringBuilder(32);
        for (byte b : buf) sb.append(String.format(Locale.US, "%02x", b & 0xff));
        return sb.toString();
    }

    private WebView webView;
    private WebNeoShell shell;
    private ValueCallback<Uri[]> filePathCallback;
    private boolean handlingBack = false;

    private static final Map<String, String> MIME = new HashMap<String, String>();
    static {
        MIME.put("html", "text/html");
        MIME.put("htm", "text/html");
        MIME.put("js", "text/javascript");
        MIME.put("mjs", "text/javascript");
        MIME.put("css", "text/css");
        MIME.put("json", "application/json");
        MIME.put("webmanifest", "application/manifest+json");
        MIME.put("svg", "image/svg+xml");
        MIME.put("png", "image/png");
        MIME.put("apng", "image/apng");
        MIME.put("jpg", "image/jpeg");
        MIME.put("jpeg", "image/jpeg");
        MIME.put("jfif", "image/jpeg");
        MIME.put("gif", "image/gif");
        MIME.put("webp", "image/webp");
        MIME.put("bmp", "image/bmp");
        MIME.put("avif", "image/avif");
        MIME.put("ico", "image/x-icon");
        MIME.put("wasm", "application/wasm");
        MIME.put("woff", "font/woff");
        MIME.put("woff2", "font/woff2");
        MIME.put("ttf", "font/ttf");
        MIME.put("otf", "font/otf");
        MIME.put("eot", "application/vnd.ms-fontobject");
        MIME.put("txt", "text/plain");
        MIME.put("md", "text/markdown");
        MIME.put("xml", "application/xml");
        MIME.put("map", "application/json");
        MIME.put("zip", "application/zip");
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        applyBars(false);

        // Native host shell first: it owns storage / processes / terminal / ports / permissions.
        shell = new WebNeoShell(this);
        shell.setToken(bridgeToken);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#F4F8FF"));
        root.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#F4F8FF"));
        webView.setLayoutParams(new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(webView);
        setContentView(root);

        shell.setJsBridge(new WebNeoShell.JsBridge() {
            @Override public void evalJs(String js) {
                if (webView != null) {
                    try { webView.evaluateJavascript(js, null); } catch (Throwable ignored) { }
                }
            }
        });

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setLoadWithOverviewMode(false);
        s.setUseWideViewPort(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        if (Build.VERSION.SDK_INT >= 26) {
            s.setSafeBrowsingEnabled(false);
        }
        s.setUserAgentString(s.getUserAgentString() + " WebNeoShell/2.0-native");

        webView.addJavascriptInterface(new NativeBridge(shell), NativeBridge.JS_NAME);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null || uri.getHost() == null) return null;
                String host = uri.getHost();
                int portHost = portFromPortHost(host);
                if (portHost > 0) {
                    WebResourceResponse proxied = proxyPortHost(portHost, uri, request);
                    if (proxied != null) return proxied;
                    return portNotForwarded();
                }
                if (ORIGIN_HOST.equalsIgnoreCase(host)) {
                    String encodedPath = uri.getEncodedPath() == null ? "/" : uri.getEncodedPath();
                    if (encodedPath.startsWith(PORT_PROXY_PREFIX)) {
                        WebResourceResponse proxied = proxyPortRequest(uri, encodedPath, request);
                        if (proxied != null) return proxied;
                        return portNotForwarded();
                    }
                    WebResourceResponse local = serveAsset(uri);
                    if (local != null) return local;
                    return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                            new HashMap<String, String>(), new ByteArrayInputStream(new byte[0]));
                }
                return null;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                // Handshake backup path (process restore etc.): the inline head script strips the
                // fragment token and calls __webneoBridgeInit, which runs the handshake.
                if (url != null && url.startsWith("https://" + ORIGIN_HOST)) {
                    view.evaluateJavascript("window.__webneoBridgeInit && window.__webneoBridgeInit('" + bridgeToken + "')", null);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && isInternalHost(uri.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) { /* no browser available */ }
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(Intent.createChooser(intent, "选择文件"), REQ_FILE_CHOOSER);
                } catch (Exception e) {
                    filePathCallback = null;
                    callback.onReceiveValue(null);
                    return false;
                }
                return true;
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage msg) {
                return true;
            }
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (Exception e) {
                    shell.toast("无法下载该文件");
                }
            }
        });

        // Always load a fresh page carrying THIS launch's bridge token.
        // (Never webView.restoreState(): a state saved by an earlier process still holds the previous
        // launch token, so the page's handshake fails with bad-token, Host.native turns false and the
        // IDE silently falls back to empty browser storage — projects appeared to be wiped on reopen.)
        webView.loadUrl(START_URL + "#__wt=" + bridgeToken);

        askStorageAccessOnce();
    }

    /**
     * Project data belongs in /sdcard/WebNeo/Projects. Ask once for the permission that allows it
     * (all-files access on Android 11+, WRITE_EXTERNAL_STORAGE on 6–10); until granted the shell
     * keeps projects in its app-specific fallback folder and moves them over once access arrives.
     */
    private void askStorageAccessOnce() {
        if (Build.VERSION.SDK_INT >= 30) {
            boolean granted;
            try { granted = Environment.isExternalStorageManager(); } catch (Throwable t) { granted = false; }
            if (granted) return;
            SharedPreferences sp = getSharedPreferences("webneo", MODE_PRIVATE);
            if (sp.getBoolean("storage_asked", false)) return;
            sp.edit().putBoolean("storage_asked", true).apply();
            try {
                new AlertDialog.Builder(this)
                        .setTitle("允许访问手机存储")
                        .setMessage("WebNeo 会把项目数据保存到 手机存储/WebNeo/Projects，方便用文件管理器查看和备份。这需要「所有文件访问权限」；暂不授权也能用，数据会先放在应用专属目录，授权后自动迁移。")
                        .setPositiveButton("去授权", new android.content.DialogInterface.OnClickListener() {
                            @Override public void onClick(android.content.DialogInterface d, int w) {
                                try { startActivity(StorageRoots.sharedAccessIntent(MainActivity.this)); } catch (Throwable ignored) { }
                            }
                        })
                        .setNegativeButton("以后再说", null)
                        .show();
            } catch (Throwable ignored) { }
        } else if (Build.VERSION.SDK_INT >= 23) {
            if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                try { requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE); }
                catch (Throwable ignored) { }
            }
        }
    }

    /** Dedicated per-port virtual host, e.g. p41000.webneo.local (keeps root-relative URLs working). */
    private static int portFromPortHost(String host) {
        if (host == null) return -1;
        Matcher m = PORT_HOST_PATTERN.matcher(host);
        if (!m.matches()) return -1;
        try {
            int port = Integer.parseInt(m.group(1));
            return (port >= 1 && port <= 65535) ? port : -1;
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    private static boolean isInternalHost(String host) {
        return host != null && (ORIGIN_HOST.equalsIgnoreCase(host) || portFromPortHost(host) > 0);
    }

    private static WebResourceResponse portNotForwarded() {
        Map<String, String> headers = new HashMap<String, String>();
        headers.put("Content-Type", "text/html; charset=utf-8");
        headers.put("Cache-Control", "no-store");
        String html = "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:sans-serif;background:#faf9ff;color:#444}"
                + "div{padding:24px;text-align:center}b{display:block;margin-bottom:8px;font-size:16px}</style></head>"
                + "<body><div><b>端口未转发</b>请回到 WebNeo 预览菜单重新开启端口预览，或在终端里重新转发该端口。</div></body></html>";
        return new WebResourceResponse("text/html", "utf-8", 404, "Not Found", headers,
                new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8)));
    }

    /** Proxy https://p<localPort>.webneo.local/<rest> to the forwarded loopback port. */
    private WebResourceResponse proxyPortHost(int localPort, Uri uri, WebResourceRequest request) {
        if (!shell.ports.hasForward(localPort)) return null;
        String path = uri.getEncodedPath();
        if (path == null || path.isEmpty()) path = "/";
        String query = uri.getEncodedQuery();
        String pathAndQuery = path + (query != null && !query.isEmpty() ? "?" + query : "");
        return shell.ports.proxyHttp(localPort, request.getMethod(), pathAndQuery, request.getRequestHeaders());
    }

    /** Legacy compatibility: proxy https://webneo.local/__port/<localPort>/<rest> to the forwarded loopback port. */
    private WebResourceResponse proxyPortRequest(Uri uri, String encodedPath, WebResourceRequest request) {
        String rest = encodedPath.substring(PORT_PROXY_PREFIX.length());
        int slash = rest.indexOf('/');
        String portStr = slash >= 0 ? rest.substring(0, slash) : rest;
        String tail = slash >= 0 ? rest.substring(slash) : "/";
        int localPort;
        try { localPort = Integer.parseInt(portStr); } catch (NumberFormatException e) { return null; }
        if (!shell.ports.hasForward(localPort)) return null;
        String query = uri.getEncodedQuery();
        String pathAndQuery = tail + (query != null && !query.isEmpty() ? "?" + query : "");
        return shell.ports.proxyHttp(localPort, request.getMethod(), pathAndQuery, request.getRequestHeaders());
    }

    /** Light or dark system bars to match the web app theme (light is the default). */
    public void applyBars(final boolean dark) {
        final int lightBar = Color.parseColor("#F4F8FF");
        final int darkBar = Color.parseColor("#162A3D");
        getWindow().setStatusBarColor(dark ? darkBar : lightBar);
        View decor = getWindow().getDecorView();
        int flags = decor.getSystemUiVisibility();
        if (dark) {
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        } else {
            flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        }
        if (Build.VERSION.SDK_INT >= 26) {
            getWindow().setNavigationBarColor(dark ? darkBar : lightBar);
            if (dark) {
                flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            } else {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
        } else {
            // Pre-O navigation bar icons are always light, so keep a dark bar there.
            getWindow().setNavigationBarColor(darkBar);
        }
        decor.setSystemUiVisibility(flags);
    }

    /** Map https://webneo.local/<path> to assets/www/<path>. */
    private WebResourceResponse serveAsset(Uri uri) {
        String path = uri.getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) path = "/index.html";
        while (path.startsWith("/")) path = path.substring(1);
        if (path.endsWith("/")) path = path + "index.html";
        if (path.contains("..")) return null;
        String ext = "";
        int dot = path.lastIndexOf('.');
        if (dot >= 0) ext = path.substring(dot + 1).toLowerCase(Locale.US);
        String mime = MIME.get(ext);
        if (mime == null) mime = "application/octet-stream";
        try {
            InputStream in = getAssets().open(ASSET_ROOT + "/" + path);
            Map<String, String> headers = new HashMap<String, String>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Cache-Control", "no-store, no-cache, must-revalidate");
            headers.put("Pragma", "no-cache");
            headers.put("Expires", "0");
            // Cross-origin isolation → SharedArrayBuffer for the bundled PHP 8.4 (php-wasm) runtime.
            // COEP is `credentialless` (not require-corp) so preview pages can still load external
            // images / scripts / CDNs that don't send CORP headers.
            headers.put("Cross-Origin-Opener-Policy", "same-origin");
            headers.put("Cross-Origin-Embedder-Policy", "credentialless");
            headers.put("Cross-Origin-Resource-Policy", "same-origin");
            boolean text = mime.startsWith("text/") || mime.equals("application/json")
                    || mime.equals("application/javascript") || mime.equals("application/manifest+json")
                    || mime.equals("application/xml") || mime.equals("image/svg+xml");
            if ("text/html".equals(mime)) {
                headers.put("Content-Security-Policy", CSP);
                headers.put("X-Content-Type-Options", "nosniff");
                headers.put("Referrer-Policy", "no-referrer");
            }
            if (text) {
                return new WebResourceResponse(mime, "utf-8", 200, "OK", headers, in);
            }
            return new WebResourceResponse(mime, null, 200, "OK", headers, in);
        } catch (IOException e) {
            return null;
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        shell.onLifecycle("start");
    }

    @Override
    protected void onResume() {
        super.onResume();
        shell.refreshStorage();
        shell.onLifecycle("resume");
    }

    @Override
    protected void onPause() {
        shell.onLifecycle("pause");
        super.onPause();
    }

    @Override
    protected void onStop() {
        shell.onLifecycle("stop");
        super.onStop();
    }

    @Override
    public void onLowMemory() {
        super.onLowMemory();
        shell.onLifecycle("lowMemory");
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        shell.onLifecycle("trim");
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        shell.permissions.onRequestPermissionsResult(requestCode, permissions, grantResults);
        shell.refreshStorage();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = data.getClipData().getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        // Do not persist WebView state: it would be restored with a stale bridge token (see onCreate).
        super.onSaveInstanceState(outState);
    }

    @Override
    public void onBackPressed() {
        if (webView == null) { super.onBackPressed(); return; }
        if (handlingBack) return;
        handlingBack = true;
        webView.evaluateJavascript(
                "(function(){try{return (window.__webneoBack && window.__webneoBack()) === true;}catch(e){return false;}})()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        handlingBack = false;
                        boolean consumed = "true".equals(value);
                        if (consumed) return;
                        if (webView.canGoBack()) {
                            webView.goBack();
                        } else {
                            MainActivity.super.onBackPressed();
                        }
                    }
                });
    }

    @Override
    protected void onDestroy() {
        if (shell != null) shell.onLifecycle("destroy");
        if (webView != null) {
            try { webView.removeJavascriptInterface(NativeBridge.JS_NAME); } catch (Throwable ignored) { }
            webView.setWebChromeClient(null);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}