package sbzy.sinus.webneo.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.database.Cursor;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.StrictMode;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

import org.json.JSONObject;

/**
 * Generic WebApp shell used by WebNeo's "package as APK" feature.
 * The website's files are injected into assets/www when the APK is built in the browser.
 */
public class ShellActivity extends Activity {
    private static final String ASSET_ROOT = "www";
    private static final String ORIGIN_HOST = "webneo.local";
    private String startUrl = "https://webneo.local/index.html";
    private static final int REQ_FILE_CHOOSER = 4321;

    private WebView webView;
    private ImageView splashView;
    private String onlineHost = "";
    private String packagingMode = "COMPILE";
    private String resourceMode = "BUNDLED_ASSETS";
    private String startupMode = "BALANCED";
    private String splashAsset = "";
    private String localEntryUrl = "https://webneo.local/index.html";
    private boolean fallbackTried = false;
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
        MIME.put("mp3", "audio/mpeg");
        MIME.put("wav", "audio/wav");
        MIME.put("mp4", "video/mp4");
        MIME.put("webm", "video/webm");
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        readWebneoConfig();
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
        showSplash(root);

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
        s.setCacheMode("SPEED".equalsIgnoreCase(startupMode) ? WebSettings.LOAD_CACHE_ELSE_NETWORK : WebSettings.LOAD_DEFAULT);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        if (Build.VERSION.SDK_INT >= 21) s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        if (Build.VERSION.SDK_INT >= 26) s.setSafeBrowsingEnabled(false);
        if ("SPEED".equalsIgnoreCase(startupMode)) {
            webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        } else if ("SIZE".equalsIgnoreCase(startupMode)) {
            // SIZE mode packages fewer non-runtime files; keep WebView at the lightest default path here.
            s.setCacheMode(WebSettings.LOAD_DEFAULT);
        }
        s.setUserAgentString(s.getUserAgentString() + " WebNeoApp/1.0");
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
                if (uri != null) {
                    String host = uri.getHost();
                    if (host != null && ORIGIN_HOST.equalsIgnoreCase(host)) return false;
                    if (host != null && !onlineHost.isEmpty()) {
                        String h = host.toLowerCase(Locale.US);
                        if (h.equals(onlineHost) || h.endsWith("." + onlineHost)) return false;
                    }
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) { /* no browser available */ }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                hideSplash();
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                hideSplash();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, android.webkit.WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    handleMainFrameError(view);
                }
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
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress >= 85) hideSplash();
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage msg) {
                return true;
            }
        });

        localEntryUrl = "https://webneo.local/" + readEntryPath();
        if (onlineHost.isEmpty()) startUrl = localEntryUrl;
        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(startUrl);
        }
    }

    /** Read build-time config injected from WebappManifest.json. */
    private void readWebneoConfig() {
        InputStream in = null;
        try {
            in = getAssets().open(ASSET_ROOT + "/.webneo-config.json");
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            JSONObject cfg = new JSONObject(new String(bos.toByteArray(), "UTF-8"));
            packagingMode = cfg.optString("packagingMode", "COMPILE");
            resourceMode = cfg.optString("resourceMode", "BUNDLED_ASSETS");
            startupMode = cfg.optString("startupPerformanceMode", "BALANCED");
            splashAsset = cfg.optString("splashAsset", "");
            String website = cfg.optString("websiteUrl", "").trim();
            if ("ONLINE".equalsIgnoreCase(packagingMode) && !website.isEmpty()) {
                Uri u = Uri.parse(website);
                String scheme = u.getScheme();
                String host = u.getHost();
                if (("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) && host != null && !host.isEmpty()) {
                    startUrl = website;
                    onlineHost = host.toLowerCase(Locale.US);
                }
            }
        } catch (Exception ignored) {
            /* no config -> legacy local-only behavior */
        } finally {
            if (in != null) try { in.close(); } catch (IOException ignored) { }
        }
    }

    private void showSplash(ViewGroup root) {
        if (splashAsset == null || splashAsset.isEmpty()) return;
        InputStream in = null;
        try {
            in = getAssets().open(ASSET_ROOT + "/" + splashAsset);
            Bitmap bmp = BitmapFactory.decodeStream(in);
            if (bmp == null) return;
            ImageView iv = new ImageView(this);
            iv.setImageBitmap(bmp);
            iv.setScaleType(ImageView.ScaleType.FIT_CENTER);
            iv.setBackgroundColor(Color.WHITE);
            root.addView(iv, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            splashView = iv;
            new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
                @Override public void run() { hideSplash(); }
            }, 8000);
        } catch (Exception ignored) {
            splashView = null;
        } finally {
            if (in != null) try { in.close(); } catch (IOException ignored) { }
        }
    }

    private void hideSplash() {
        final ImageView v = splashView;
        if (v == null) return;
        splashView = null;
        v.animate().alpha(0f).setDuration(180).withEndAction(new Runnable() {
            @Override public void run() {
                if (v.getParent() instanceof ViewGroup) ((ViewGroup) v.getParent()).removeView(v);
            }
        }).start();
    }

    private boolean assetExists(String path) {
        InputStream in = null;
        try {
            in = getAssets().open(ASSET_ROOT + "/" + path);
            return true;
        } catch (IOException e) {
            return false;
        } finally {
            if (in != null) try { in.close(); } catch (IOException ignored) { }
        }
    }

    private void handleMainFrameError(WebView view) {
        hideSplash();
        if (!onlineHost.isEmpty() && !fallbackTried && "BUNDLED_ASSETS".equalsIgnoreCase(resourceMode)) {
            fallbackTried = true;
            String entry = readEntryPath();
            if (!localEntryUrl.endsWith("/" + entry)) localEntryUrl = "https://webneo.local/" + entry;
            if (assetExists(entry)) view.loadUrl(localEntryUrl);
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

        /** Launch the system package installer for an APK that saveFile() already wrote to Downloads/WebNeo. */
        @JavascriptInterface
        public boolean installApk(String name) {
            final String target = (name == null || name.trim().isEmpty()) ? lastSavedName : name.trim();
            if (target == null || target.isEmpty()) {
                toast("还没有可安装的 APK，请先编译");
                return false;
            }
            return openInstaller(target);
        }

        /** Save a base64 payload into the device Downloads/WebNeo folder (blob: downloads are unsupported in WebView). */
        @JavascriptInterface
        public void saveFile(String name, String base64, String mime) {
            if (name == null || name.trim().isEmpty()) name = "webneo-file";
            name = name.replace('/', '_').replace('\\', '_').replace(':', '_');
            final String safeName = name;
            final String type = (mime == null || mime.trim().isEmpty()) ? "application/octet-stream" : mime;
            final byte[] bytes;
            try {
                bytes = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
            } catch (Exception e) {
                toast("保存失败：文件数据无效");
                return;
            }
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        String location = writeDownload(safeName, type, bytes);
                        lastSavedName = safeName;
                        toast("已保存到 " + location);
                    } catch (Exception e) {
                        toast("保存失败：" + e.getMessage());
                    }
                }
            });
        }
    }

    /** Fire ACTION_VIEW on an APK living in Downloads/WebNeo so the system installer opens it. */
    private boolean openInstaller(final String name) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    // 只看最新的那一行（同名文件可能残留多行）
                    Uri apkUri = findLatestDownload(name);
                    if (apkUri == null) {
                        File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                        File sub = dir == null ? null : new File(dir, "WebNeo");
                        File f = sub == null ? null : new File(sub, name);
                        if (f != null && f.exists()) {
                            StrictMode.setVmPolicy(new StrictMode.VmPolicy.Builder().build());
                            apkUri = Uri.fromFile(f);
                        }
                    }
                    if (apkUri == null) {
                        toast("找不到安装包，请重新编译");
                        return;
                    }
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

    private void toast(final String message) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(ShellActivity.this, message, Toast.LENGTH_SHORT).show();
            }
        });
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
