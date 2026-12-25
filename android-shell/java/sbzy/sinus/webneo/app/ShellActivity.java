package sbzy.sinus.webneo.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.BufferedOutputStream;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Generic WebApp shell used by WebNeo's "package as APK" feature.
 * The website's files are injected into assets/www when the APK is built in the browser.
 *
 * Files exported from the web app (APKs, zips, images …) stay inside the app's private
 * directory {@code filesDir/build/} — nothing is written to shared storage or Downloads.
 * Installing is done by handing a content:// URI (served by {@link ApkProvider}) to the
 * system package installer through a plain ACTION_VIEW intent.
 */
public class ShellActivity extends Activity {
    private static final String ASSET_ROOT = "www";
    private static final String ORIGIN_HOST = "webneo.local";
    private String startUrl = "https://webneo.local/index.html";
    private static final int REQ_FILE_CHOOSER = 4321;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    /** Name of the last file handed over by the packaged app (used by installApk). */
    private String lastSavedName = null;

    private static final Map<String, String> MIME = new HashMap<>();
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
        MIME.put("jpg", "image/jpeg");
        MIME.put("jpeg", "image/jpeg");
        MIME.put("gif", "image/gif");
        MIME.put("webp", "image/webp");
        MIME.put("ico", "image/x-icon");
        MIME.put("wasm", "application/wasm");
        MIME.put("woff", "font/woff");
        MIME.put("woff2", "font/woff2");
        MIME.put("ttf", "font/ttf");
        MIME.put("otf", "font/otf");
        MIME.put("txt", "text/plain");
        MIME.put("md", "text/markdown");
        MIME.put("xml", "application/xml");
        MIME.put("map", "application/json");
        MIME.put("zip", "application/zip");
        MIME.put("apk", "application/vnd.android.package-archive");
        MIME.put("mp3", "audio/mpeg");
        MIME.put("wav", "audio/wav");
        MIME.put("mp4", "video/mp4");
        MIME.put("webm", "video/webm");
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#FFFFFF"));
        getWindow().setNavigationBarColor(Color.parseColor("#FFFFFF"));
        View decor = getWindow().getDecorView();
        int flags = decor.getSystemUiVisibility();
        flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= 26) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        decor.setSystemUiVisibility(flags);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.WHITE);
        root.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.WHITE);
        webView.setLayoutParams(new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(webView);
        setContentView(root);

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
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        if (Build.VERSION.SDK_INT >= 21) s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        if (Build.VERSION.SDK_INT >= 26) s.setSafeBrowsingEnabled(false);
        s.setUserAgentString(s.getUserAgentString() + " WebNeoApp/1.0");
        webView.addJavascriptInterface(new Bridge(), "WebNeoAndroid");

        // 页面里的 http/https 下载：直接在应用内抓取并保存到 filesDir/build/，
        // 不经系统下载器，也不写公共下载目录。
        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimeType, long contentLength) {
                handleWebDownload(url, userAgent, mimeType);
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && ORIGIN_HOST.equalsIgnoreCase(uri.getHost())) {
                    WebResourceResponse local = serveAsset(uri);
                    if (local != null) return local;
                    return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                            new HashMap<String, String>(), new ByteArrayInputStream(new byte[0]));
                }
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && ORIGIN_HOST.equalsIgnoreCase(uri.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) { /* no browser available */ }
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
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

        startUrl = "https://webneo.local/" + readEntryPath();
        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(startUrl);
        }
    }

    /** Entry html path (relative to assets/www) is written by the packager into assets/www/.webneo-entry. */
    private String readEntryPath() {
        InputStream in = null;
        try {
            in = getAssets().open(ASSET_ROOT + "/.webneo-entry");
            byte[] buf = new byte[512];
            int n = in.read(buf);
            if (n > 0) {
                String raw = new String(buf, 0, n, "UTF-8").trim();
                int nl = raw.indexOf('\n');
                if (nl >= 0) raw = raw.substring(0, nl).trim();
                raw = raw.replace("\\", "/");
                while (raw.startsWith("/")) raw = raw.substring(1);
                if (!raw.isEmpty() && !raw.contains("..")) return raw;
            }
        } catch (IOException ignored) {
            /* fall back to index.html */
        } finally {
            if (in != null) try { in.close(); } catch (IOException ignored) { }
        }
        return "index.html";
    }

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
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            boolean text = mime.startsWith("text/") || mime.equals("application/json")
                    || mime.equals("application/javascript") || mime.equals("application/manifest+json")
                    || mime.equals("application/xml") || mime.equals("image/svg+xml");
            if (text) {
                return new WebResourceResponse(mime, "utf-8", 200, "OK", headers, in);
            }
            return new WebResourceResponse(mime, null, 200, "OK", headers, in);
        } catch (IOException e) {
            return null;
        }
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
                    for (int i = 0; i < count; i++) results[i] = data.getClipData().getItemAt(i).getUri();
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
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.setWebChromeClient(null);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    /** Methods exposed to the packaged web app as window.WebNeoAndroid (same contract as the IDE shell). */
    public class Bridge {
        @JavascriptInterface
        public String getPlatform() {
            return "android";
        }

        @JavascriptInterface
        public String getVersion() {
            return "1.0.0";
        }

        @JavascriptInterface
        public void toast(String message) {
            if (message != null) ShellActivity.this.toast(message);
        }

        /** Open an arbitrary URI/scheme (e.g. mqqapi:// group card) with the system handler. */
        @JavascriptInterface
        public boolean openIntent(String uri) {
            if (uri == null || uri.trim().isEmpty()) return false;
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(uri.trim()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** Name of the last file saved through saveFile() — lets the web app offer "install now". */
        @JavascriptInterface
        public String getLastSavedFile() {
            return lastSavedName == null ? "" : lastSavedName;
        }

        /**
         * 把 blob / base64 数据保存到应用私有的 build/ 目录（filesDir/build/<name>）。
         * 不写公共下载目录，也不经系统下载器。
         */
        @JavascriptInterface
        public boolean saveFile(String name, String base64, String mime) {
            final String safe = sanitizeFileName(name);
            final byte[] bytes;
            try {
                bytes = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
            } catch (Exception e) {
                toast("保存失败：文件数据无效");
                return false;
            }
            if (bytes.length == 0) {
                toast("保存失败：文件内容为空");
                return false;
            }
            try {
                File dir = ApkProvider.dirOf(ShellActivity.this);
                File target = new File(dir, safe);
                OutputStream out = new BufferedOutputStream(new FileOutputStream(target));
                try {
                    out.write(bytes);
                    out.flush();
                } finally {
                    try { out.close(); } catch (IOException ignored) { }
                }
                lastSavedName = safe;
                toast("已保存到应用内 build/" + safe);
                return true;
            } catch (Exception e) {
                toast("保存失败：" + e.getMessage());
                return false;
            }
        }

        /**
         * 用 Intent 调起系统安装器：content://sbzy.sinus.webneo.apkprovider/build/<name>。
         * 文件来自应用私有的 build/ 目录，不经过 Downloads。
         */
        @JavascriptInterface
        public boolean installApk(String name) {
            final String target = sanitizeFileName(
                    (name == null || name.trim().isEmpty()) ? lastSavedName : name);
            if (target == null || target.isEmpty()) {
                toast("还没有可安装的 APK，请先编译");
                return false;
            }
            File file = new File(ApkProvider.dirOf(ShellActivity.this), target);
            if (!file.exists()) {
                toast("找不到安装包 build/" + target + "，请先重新编译");
                return false;
            }
            // Android 8+：需要「安装未知应用」权限，没有就带用户去开。
            if (Build.VERSION.SDK_INT >= 26) {
                try {
                    if (!getPackageManager().canRequestPackageInstalls()) {
                        Intent settings = new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + getPackageName()));
                        settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(settings);
                        toast("请在设置里允许「安装未知应用」后再点一次安装");
                        return false;
                    }
                } catch (Exception ignored) { }
            }
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Uri apkUri = ApkProvider.uriFor(ShellActivity.this, target);
                        Intent intent = new Intent(Intent.ACTION_VIEW);
                        intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                    } catch (Exception e) {
                        toast("无法启动安装：如未允许「安装未知应用」，请到系统设置里开启");
                    }
                }
            });
            return true;
        }
    }

    /* =========================== in-app downloads =========================== */

    /**
     * 页面里的 http/https 下载：应用内直接抓下来存到 filesDir/build/<name>，
     * 然后 toast 提示。整个过程不调用系统 DownloadManager、不写公共目录。
     */
    private void handleWebDownload(final String url, final String userAgent, final String mimeType) {
        if (url == null || url.trim().isEmpty()) return;
        final String link = url.trim();
        if (!link.startsWith("http://") && !link.startsWith("https://")) {
            toast("这个链接无法在应用内下载");
            return;
        }
        final String name = sanitizeFileName(fileNameFromUrl(link));
        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                InputStream in = null;
                OutputStream out = null;
                try {
                    conn = (HttpURLConnection) new URL(link).openConnection();
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    if (userAgent != null && !userAgent.isEmpty()) conn.setRequestProperty("User-Agent", userAgent);
                    conn.connect();
                    int code = conn.getResponseCode();
                    if (code < 200 || code >= 300) {
                        toast("下载失败：HTTP " + code);
                        return;
                    }
                    in = conn.getInputStream();
                    File dir = ApkProvider.dirOf(ShellActivity.this);
                    File target = new File(dir, name);
                    out = new BufferedOutputStream(new FileOutputStream(target));
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    out.flush();
                    lastSavedName = name;
                    toast("已下载到应用内 build/" + name);
                } catch (Exception e) {
                    toast("下载失败：" + e.getMessage());
                } finally {
                    if (out != null) try { out.close(); } catch (IOException ignored) { }
                    if (in != null) try { in.close(); } catch (IOException ignored) { }
                    if (conn != null) conn.disconnect();
                }
            }
        }, "webneo-download").start();
    }

    private String fileNameFromUrl(String url) {
        try {
            String path = Uri.parse(url).getLastPathSegment();
            if (path != null && !path.trim().isEmpty()) return path;
        } catch (Exception ignored) { }
        return "download";
    }

    private String sanitizeFileName(String name) {
        if (name == null || name.trim().isEmpty()) name = "webneo-file";
        String s = name.trim().replace('/', '_').replace('\\', '_').replace(':', '_')
                .replace('\n', '_').replace('\r', '_');
        if (s.contains("..")) s = s.replace("..", "_");
        return s;
    }

    private void toast(final String message) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(ShellActivity.this, message, Toast.LENGTH_SHORT).show();
            }
        });
    }
}
