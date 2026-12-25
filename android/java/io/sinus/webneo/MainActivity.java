package io.sinus.webneo;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.database.Cursor;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.StrictMode;
import android.provider.MediaStore;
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

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * WebNeo Android shell.
 * Serves the bundled web app (assets/www) from a virtual https origin so that
 * ES modules, service workers and localStorage all run in a secure context.
 */
public class MainActivity extends Activity {
    private static final String ASSET_ROOT = "www";
    private static final String ORIGIN_HOST = "webneo.local";
    private static final String START_URL = "https://webneo.local/index.html";
    private static final int REQ_FILE_CHOOSER = 4321;

    private WebView webView;
    private String lastSavedName = null;
    private ValueCallback<Uri[]> filePathCallback;
    private boolean handlingBack = false;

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
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        applySystemBars(false);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#F4F8FF"));
        root.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#F4F8FF"));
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
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setLoadWithOverviewMode(false);
        s.setUseWideViewPort(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        if (Build.VERSION.SDK_INT >= 26) {
            s.setSafeBrowsingEnabled(false);
        }
        s.setUserAgentString(s.getUserAgentString() + " WebNeoShell/1.4.0");

        webView.addJavascriptInterface(new Bridge(), "WebNeoAndroid");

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
                    toast("无法下载该文件");
                }
            }
        });

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(START_URL);
        }
    }

    /** Light or dark system bars to match the web app theme (light is the default). */
    private void applySystemBars(final boolean dark) {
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
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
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
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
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
        if (webView != null) {
            webView.setWebChromeClient(null);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private void toast(final String msg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show();
            }
        });
    }

    /** Methods exposed to the web app as window.WebNeoAndroid. */
    public class Bridge {
        @JavascriptInterface
        public String getPlatform() {
            return "android";
        }

        @JavascriptInterface
        public String getVersion() {
            return "Beta2";
        }

        /** Called by the web app whenever the resolved light/dark theme changes. */
        @JavascriptInterface
        public void setTheme(final String theme) {
            final boolean dark = "dark".equalsIgnoreCase(theme);
            MainActivity.this.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    applySystemBars(dark);
                }
            });
        }

        @JavascriptInterface
        public void toast(String message) {
            if (message != null) MainActivity.this.toast(message);
        }

        /** Save a base64 payload into the device Downloads/WebNeo folder. */
        @JavascriptInterface
        public void saveFile(String name, String base64, String mime) {
            if (name == null || name.trim().isEmpty()) name = "webneo-file";
            name = name.replace('/', '_').replace('\\', '_').replace(':', '_');
            if (mime == null || mime.trim().isEmpty()) mime = "application/octet-stream";
            final byte[] bytes;
            try {
                bytes = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
            } catch (Exception e) {
                toast("保存失败：文件数据无效");
                return;
            }
            try {
                final String location = writeDownload(name, mime, bytes);
                lastSavedName = name;
                toast("已保存到 " + location);
            } catch (Exception e) {
                toast("保存失败：" + e.getMessage());
            }
        }

        /** Open an arbitrary URI/scheme (QQ group card, Bilibili space, …) with the system handler. */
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

        /** Launch the system package installer for an APK that saveFile() wrote to Downloads/WebNeo. */
        @JavascriptInterface
        public boolean installApk(String name) {
            final String target = (name == null || name.trim().isEmpty()) ? lastSavedName : name.trim();
            if (target == null || target.isEmpty()) {
                toast("还没有可安装的 APK");
                return false;
            }
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        // 只看最新的那一行（同名文件可能残留多行）
                        Uri apkUri = findLatestDownload(target);
                        if (apkUri == null) {
                            File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                            File sub = dir == null ? null : new File(dir, "WebNeo");
                            File f = sub == null ? null : new File(sub, target);
                            if (f != null && f.exists()) {
                                StrictMode.setVmPolicy(new StrictMode.VmPolicy.Builder().build());
                                apkUri = Uri.fromFile(f);
                            }
                        }
                        if (apkUri == null) { toast("找不到安装包，请重新编译"); return; }
                        Intent intent = new Intent(Intent.ACTION_VIEW);
                        intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                    } catch (Exception e) {
                        toast("无法启动安装：请在系统设置里允许「安装未知应用」");
                    }
                }
            });
            return true;
        }
    }

    /**
     * 取 Downloads/WebNeo 里同名的最新一条 MediaStore 记录。
     * 同名文件会被 MediaStore 记成多行，旧实现取第一行 → 安装到的可能是上一次（旧图标）的包。
     */
    private Uri findLatestDownload(String name) {
        if (Build.VERSION.SDK_INT < 29) return null;
        String[] projection = new String[]{MediaStore.MediaColumns._ID};
        String relPath = Environment.DIRECTORY_DOWNLOADS + "/WebNeo";
        String[][] queries = new String[][]{
            {MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?", name, relPath + "%"},
            {MediaStore.MediaColumns.DISPLAY_NAME + "=?", name}
        };
        for (String[] q : queries) {
            Cursor cursor = null;
            try {
                String[] args = q.length > 2 ? new String[]{q[1], q[2]} : new String[]{q[1]};
                cursor = getContentResolver().query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, projection, q[0], args,
                        MediaStore.MediaColumns._ID + " DESC");
                if (cursor != null && cursor.moveToFirst()) {
                    return ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cursor.getLong(0));
                }
            } catch (Exception ignored) {
            } finally {
                if (cursor != null) cursor.close();
            }
        }
        return null;
    }

    private String writeDownload(String name, String mime, byte[] bytes) throws IOException {
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/WebNeo");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            ContentResolver resolver = getContentResolver();
            // 先删掉同名的旧文件：MediaStore 同名会留多行，安装时容易拿到上一次的旧包（旧图标/旧代码）
            try {
                resolver.delete(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                        MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?",
                        new String[]{name, Environment.DIRECTORY_DOWNLOADS + "/WebNeo%"});
            } catch (Exception ignored) {
            }
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IOException("无法创建下载文件");
            OutputStream out = null;
            try {
                out = resolver.openOutputStream(uri);
                if (out == null) throw new IOException("无法写入下载文件");
                out.write(bytes);
                out.flush();
            } finally {
                if (out != null) try { out.close(); } catch (IOException ignored) { }
            }
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, values, null, null);
            return "下载/WebNeo/" + name;
        }
        File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) dir = new File(getFilesDir(), "Downloads");
        File sub = new File(dir, "WebNeo");
        if (!sub.exists() && !sub.mkdirs()) throw new IOException("无法创建目录");
        File target = new File(sub, name);
        FileOutputStream fos = new FileOutputStream(target);
        try {
            fos.write(bytes);
            fos.flush();
        } finally {
            try { fos.close(); } catch (IOException ignored) { }
        }
        return target.getAbsolutePath();
    }
}